import { randomBytes, randomUUID } from "node:crypto";
import type { ClientRequest, IncomingMessage } from "node:http";
import { request } from "node:https";
import { taskEventKinds, taskLabels } from "@nutshell/core/task-notifications";
import { afterEach, expect, test, vi } from "vitest";
import { sendTaskMail, taskCapture } from "./task-mail.ts";

vi.mock("node:https", () => ({ request: vi.fn() }));
const config = {
  origin: "https://127.0.0.1:3444", captureKey: randomBytes(32).toString("base64url"), ca: "-----BEGIN CERTIFICATE-----\nmock",
};
const input = {
  id: randomUUID(), taskId: randomUUID(), repositoryId: "12345", email: "reader@example.test", kind: "assigned" as const,
};
const destination = "https://127.0.0.1:3443/app/repos/12345/workspace?task=" + input.taskId;

afterEach(() => vi.resetAllMocks());

function respond(statusCode: number) {
  const end = vi.fn<(body: string) => void>();
  vi.mocked(request).mockImplementationOnce((_url, _options, receive) => {
    receive?.({ statusCode, destroy() {} } as IncomingMessage);
    return { on: vi.fn(), end } as unknown as ClientRequest;
  });
  return end;
}

test.each(taskEventKinds)("captures minimal HTML and plain text for %s", async kind => {
  const end = respond(204);
  await sendTaskMail(config, { ...input, kind });
  expect(request).toHaveBeenCalledWith(new URL("/capture", config.origin), expect.objectContaining({
    method: "POST", agent: false, ca: config.ca, rejectUnauthorized: true, signal: expect.any(AbortSignal),
    headers: expect.objectContaining({ Authorization: "Bearer " + config.captureKey, "Content-Type": "application/json" }),
  }), expect.any(Function));
  const capture = taskCapture.parse(JSON.parse(end.mock.calls[0]![0]));
  expect(capture).toMatchObject({ ...input, kind, subject: taskLabels[kind] + " · Nutshell" });
  expect(capture.html).toContain("<p>" + capture.text.split("\n")[0] + "</p>");
  const parts = [capture.subject, capture.text, capture.html].join(" ");
  for (const secret of [input.email, input.id, config.captureKey]) expect(parts).not.toContain(secret);
  if (kind === "deleted") {
    expect(parts).not.toContain(input.taskId);
    expect(parts).not.toMatch(/https:|<a /u);
  } else {
    expect(capture.html).toContain('href="' + destination + '" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer"');
    expect(capture.html).toContain("Open task in Nutshell</a>");
    expect(capture.text).toContain(destination);
    expect(capture.text).toContain("current workspace access");
  }
});

test("rejects internal addresses, additional details, invalid paths and untrusted endpoints without sending", async () => {
  for (const extra of [
    { email: "github-12@GITHUB.NUTSHELL.INVALID" }, { email: "reader@example.test\r\nprivate" }, { title: "private task" },
    { id: "not-an-event" }, { repositoryId: "01" }, { repositoryId: "9007199254740992" }, { taskId: input.taskId + "&next=other" },
    { repositoryId: "/other" }, { url: "https://example.test" }, { html: "<img>" },
  ]) await expect(sendTaskMail(config, { ...input, ...extra })).rejects.toThrow("Invalid local mail request.");
  for (const extra of [{ origin: "https://mail.example.test" }, { ca: "" }, { captureKey: "" }]) {
    await expect(sendTaskMail({ ...config, ...extra }, input)).rejects.toThrow();
  }
  expect(request).not.toHaveBeenCalled();
});

test.each([200, 302, 409, 503])("rejects status %i without accepting, forwarding or leaking details", async status => {
  respond(status);
  await expect(sendTaskMail(config, input)).rejects.toThrow(/^Local mail capture failed\.$/u);
  expect(request).toHaveBeenCalledTimes(1);
});
