import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer, request, type ClientRequest, type IncomingMessage } from "node:http";
import { request as send } from "node:https";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createReviewMailHandler, sendAccountLink } from "./review-mail.ts";
import { sendTaskMail, taskCapture } from "./task-mail.ts";

vi.mock("node:https", () => ({ request: vi.fn() }));

const host = "127.0.0.1:3444";
const origin = "https://" + host;
const viewerKey = randomBytes(32).toString("base64url");
const captureKey = randomBytes(32).toString("base64url");
const settings = { origin, viewerKey, captureKey };
const app = "https://127.0.0.1:3443";
const payload = { email: "reader@example.test", purpose: "verify" as const, url: app + "/api/auth/verify-email?token=original" };
const reset = { ...payload, purpose: "reset" as const, url: app + "/api/auth/reset-password/" };
const capture = { authorization: "Bearer " + captureKey, "content-type": "application/json" };
const view = { origin, "content-type": "application/x-www-form-urlencoded" };
const form = new URLSearchParams({ key: viewerKey }).toString();

async function taskEnvelope() {
  const end = vi.fn<(body: string) => void>();
  vi.mocked(send).mockImplementationOnce((_url, _options, receive) => {
    receive?.({ statusCode: 204, destroy() {} } as IncomingMessage);
    return { on: vi.fn(), end } as unknown as ClientRequest;
  });
  await sendTaskMail({ origin, captureKey, ca: "-----BEGIN CERTIFICATE-----\nmock" }, {
    id: randomUUID(), taskId: randomUUID(), repositoryId: "8123", email: "o'connor@example.test", kind: "assigned",
  });
  return taskCapture.parse(JSON.parse(end.mock.calls[0]![0]));
}

afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
});

describe("private local inbox", () => {
  let port: number;

  // The launcher owns TLS. Use an ephemeral loopback socket to exercise the actual HTTP listener.
  beforeEach(async () => {
    const server = createServer(createReviewMailHandler(settings)).listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing local port.");
    port = address.port;
    return () => new Promise<void>((resolve) => server.close(() => resolve()));
  });

  async function call(path: string, body?: string, headers: Record<string, string> = {}) {
    const client = request({ hostname: "127.0.0.1", port, path, method: body === undefined ? "GET" : "POST",
      headers: { host, ...headers }, agent: false });
    const received = once(client, "response");
    client.end(body);
    const [response] = await received as [IncomingMessage];
    let html = "";
    for await (const chunk of response) html += chunk;
    expect(response.headers["cache-control"]).toBe("private, no-store");
    expect(response.headers["set-cookie"]).toBeUndefined();
    expect(html).not.toContain(viewerKey);
    expect(html).not.toContain(captureKey);
    return { status: response.statusCode, html, headers: response.headers };
  }

  test("shows a key form on every GET and both email formats only after explicit unlock", async () => {
    const saved = await call("/capture", JSON.stringify(payload), capture);
    expect(saved).toMatchObject({ status: 204, html: "" });
    const locked = await call("/");
    expect(locked.status).toBe(200);
    expect(locked.html).toContain('type="password"');
    expect(locked.html).not.toContain(payload.url);
    expect(locked.html).not.toContain(payload.email);
    expect(locked.headers["content-security-policy"]).toContain("frame-ancestors 'none'");
    const inbox = await call("/", form, view);
    expect(inbox.status).toBe(200);
    expect(inbox.html).toContain("No email is sent.");
    expect(inbox.html).toContain(payload.email);
    expect(inbox.html).toContain('href="' + payload.url + '"');
    expect(inbox.html).toContain(payload.url + "\n\nKeep this link private");
    expect((await call("/")).html).toBe(locked.html);
  });

  test("keeps the latest password reset and verification links separately", async () => {
    for (const mail of [payload, { ...reset, url: reset.url + "first" }, { ...reset, url: reset.url + "second" }]) {
      expect((await call("/capture", JSON.stringify(mail), capture)).status).toBe(204);
    }
    const inbox = await call("/", "key=" + viewerKey, view);
    expect(inbox.html).not.toContain(reset.url + "first");
    expect(inbox.html.split(reset.url + "second")).toHaveLength(3);
    expect(inbox.html).toContain("Verify your Nutshell email");
    expect(inbox.html).toContain("Set your Nutshell password");
    expect(inbox.html).toContain(payload.url);
  });

  test("rejects cross-origin reads, forged hosts, URL parameters, duplicate fields and swapped keys", async () => {
    expect((await call("/capture", JSON.stringify(payload), capture)).status).toBe(204);
    for (const result of [
      await call("/", form, { ...view, host: "other.test" }),
      await call("/", form, { ...view, origin: "https://127.0.0.1:3443" }),
      await call("/", form, { "content-type": view["content-type"] }),
      await call("/", form + "&key=wrong", view),
      await call("/", "key=" + captureKey, view),
      await call("/?key=wrong"),
      await call("/", form, { origin, "content-type": "text/plain" }),
    ]) {
      expect(result.status).toBeGreaterThanOrEqual(400);
      expect(result.html).not.toContain(payload.url);
      expect(result.html).not.toContain(payload.email);
    }
  });

  test("requires machine authorization and validates bounded strict JSON before saving", async () => {
    const body = JSON.stringify(payload);
    for (const headers of [{}, { ...capture, origin }, { ...capture, host: "other.test" },
      { ...capture, authorization: "Bearer " + viewerKey }]) {
      expect((await call("/capture", body, headers)).status).toBe(403);
    }
    expect((await call("/capture", body, { ...capture, "content-type": "text/plain" })).status).toBe(415);
    for (const invalid of ["{", "null", JSON.stringify({ ...payload, email: "<img>@example.test" }),
      JSON.stringify({ ...payload, purpose: "other" }),
      JSON.stringify({ ...payload, url: "https://example.org/api/auth/verify-email?token=no" }), JSON.stringify({ ...payload, html: "<script>" })]) {
      expect((await call("/capture", invalid, capture)).status).toBe(400);
    }
    expect((await call("/capture", "x".repeat(2049), capture)).status).toBe(413);
    expect((await call("/", form, view)).html).toContain("No recent messages");
  });

  test("escapes addresses, replaces rotated links and forgets mail after five minutes", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const first = { ...payload, email: "o'connor@example.test" };
    expect((await call("/capture", JSON.stringify(first), capture)).status).toBe(204);
    vi.advanceTimersByTime(60_000);
    expect((await call("/capture", JSON.stringify({ ...first, url: app + "/api/auth/verify-email?token=updated" }), capture)).status).toBe(204);
    vi.advanceTimersByTime(240_000);
    const inbox = await call("/", form, view);
    expect(inbox.html).toContain("o&#39;connor@example.test");
    expect(inbox.html).not.toContain(payload.url);
    expect(inbox.html).toContain("token=updated");
    vi.advanceTimersByTime(60_000);
    expect((await call("/", form, view)).html).toContain("No recent messages");
  });

  test("protects the exact task mail parts, rejects altered templates and gates captures and reads separately", async () => {
    const mail = await taskEnvelope();
    const body = JSON.stringify(mail);
    for (const headers of [{}, { ...capture, origin }, { ...capture, authorization: "Bearer " + viewerKey }]) {
      expect((await call("/capture", body, headers)).status).toBe(403);
    }
    for (const extra of [
      { html: mail.html.replace("127.0.0.1", "example.test") }, { html: "<img src=x>" }, { subject: "<script>" },
      { taskId: "../other" }, { repositoryId: "000" }, { kind: "unknown" }, { kind: "deleted" },
      { text: "private detail" }, { title: "private title" }, { url: "https://example.org" },
    ]) expect((await call("/capture", JSON.stringify({ ...mail, ...extra }), capture)).status).toBe(400);
    expect((await call("/", form, view)).html).toContain("No recent messages");
    expect(await call("/capture", body, capture)).toMatchObject({ status: 204, html: "" });
    for (const locked of [await call("/"), await call("/", "key=" + captureKey, view), await call("/", form, { ...view, origin: "null" })]) {
      expect(locked.html).not.toContain(mail.taskId);
      expect(locked.html).not.toContain(mail.subject);
    }
    const { html } = await call("/", form, view);
    expect(html).toContain('<article data-task-mail="assigned">');
    expect(html).not.toContain("data-message");
    expect(html).not.toContain(mail.id);
    expect(html).toContain("To o&#39;connor@example.test");
    expect(html).toContain("<h2>" + mail.subject + "</h2>");
    expect(html).toContain('<section aria-label="HTML email">' + mail.html + "</section>");
    expect(html).toContain("<pre>" + mail.text + "</pre>");
  });

  test("acknowledges retries once without changing recipients, extending expiry or reviving expired mail", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const mail = await taskEnvelope();
    const deliver = () => call("/capture", JSON.stringify(mail), capture);
    expect((await deliver()).status).toBe(204);
    vi.advanceTimersByTime(60_000);
    expect((await deliver()).status).toBe(204);
    expect((await call("/capture", JSON.stringify({ ...mail, email: "other@example.test" }), capture)).status).toBe(409);
    const { html } = await call("/", form, view);
    expect(html.match(/data-task-mail/gu)).toHaveLength(1);
    expect(html).not.toContain("other@example.test");
    vi.advanceTimersByTime(240_000);
    expect((await deliver()).status).toBe(204);
    expect((await call("/", form, view)).html).toContain("No recent messages");
  });

  test("keeps fifty recent task emails without evicting an account link or interfering with its selector", async () => {
    const mail = await taskEnvelope();
    expect((await call("/capture", JSON.stringify(payload), capture)).status).toBe(204);
    for (let i = 0; i < 51; ++i) {
      const entry = { ...mail, id: randomUUID(), email: "task" + i + "@example.test" };
      expect((await call("/capture", JSON.stringify(entry), capture)).status).toBe(204);
    }
    const { html } = await call("/", form, view);
    expect(html.match(/data-task-mail/gu)).toHaveLength(50);
    expect(html.match(/data-message/gu)).toHaveLength(1);
    expect(html).toContain('href="' + payload.url + '"');
    expect(html).not.toContain("task0@example.test");
    expect(html.indexOf("task1@example.test")).toBeGreaterThan(html.indexOf("task50@example.test"));
  });
});

describe("local capture client", () => {
  const client = { origin, captureKey, ca: "-----BEGIN CERTIFICATE-----\nmock" };

  test("refuses shared or weak keys, missing CA, invalid links and non-loopback endpoints", async () => {
    expect(() => createReviewMailHandler({ ...settings, viewerKey: captureKey })).toThrow();
    expect(() => createReviewMailHandler({ ...settings, viewerKey: "short" })).toThrow();
    const deliver = (config: typeof client) => sendAccountLink(config, payload.email, payload.purpose, payload.url, app);
    for (const invalid of ["http://" + host, origin + "/capture", "https://other.test:3444", origin + "@other.test"]) {
      await expect(deliver({ ...client, origin: invalid })).rejects.toThrow();
    }
    await expect(deliver({ ...client, ca: "" })).rejects.toThrow();
    await expect(sendAccountLink(client, payload.email, "verify", "http://untrusted.invalid", app)).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
  });

  test("pins the local certificate, limits request time and rejects redirects without forwarding", async () => {
    const responses = [204, 204, 307];
    const end = vi.fn();
    vi.mocked(send).mockImplementation((_url, _options, receive) => {
      receive?.({ statusCode: responses.shift(), destroy() {} } as IncomingMessage);
      return { on: vi.fn(), end } as unknown as ClientRequest;
    });
    await sendAccountLink(client, payload.email, payload.purpose, payload.url, app);
    expect(end).toHaveBeenCalledWith(JSON.stringify(payload));
    expect(send).toHaveBeenCalledWith(new URL("/capture", origin), expect.objectContaining({
      agent: false, ca: client.ca, rejectUnauthorized: true, method: "POST", signal: expect.any(AbortSignal),
      headers: expect.objectContaining({ Authorization: "Bearer " + captureKey }),
    }), expect.any(Function));
    await sendAccountLink(client, payload.email, reset.purpose, reset.url + "sent", app);
    expect(end).toHaveBeenLastCalledWith(JSON.stringify({ ...reset, url: reset.url + "sent" }));
    await expect(sendAccountLink(client, payload.email, payload.purpose, payload.url, app)).rejects.toThrow("Local mail capture failed.");
    expect(send).toHaveBeenCalledTimes(3);
  });
});
