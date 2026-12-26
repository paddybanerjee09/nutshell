import { personalDownloadFormat } from "@nutshell/core/personal-download";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prepareDownload, type DownloadSource } from "./download-request";
import { PersonalDownload } from "./personal-download";

const send = vi.fn<typeof fetch>();
const session = "s".repeat(43);
const timestamp = "2026-12-26T10:00:00.000Z";
const header = { format: personalDownloadFormat, exportedAt: timestamp };
const account = { ...header, kind: "account", records: [{
  name: "A", email: null, githubId: null, timeZone: "UTC", githubLinked: false, createdAt: timestamp, updatedAt: timestamp,
  sessions: [{ current: true, browser: "Firefox", createdAt: timestamp, expiresAt: timestamp }], sessionsTruncated: false,
}] };
const group = { kind: "messages", conversation: "group", repositoryId: "123",
  roomId: "fa181e42-b59c-48ef-a034-4b8d6a6b430d", participationId: "eb4b06bb-4a6c-4492-bf8f-f1020f2f48a0" } as const;
const message = { body: "Hello", version: 1, createdAt: timestamp, editedAt: null };
const page = { ...header, kind: "messages", conversation: "group", repository: "project", records: [message] };
const signal = new AbortController().signal;

beforeEach(() => { send.mockReset(); vi.stubGlobal("fetch", send); });
afterEach(() => { vi.unstubAllGlobals(); });

describe("personal downloads", () => {
  it("keeps private references out of markup and waits for explicit activation", () => {
    for (const source of [{ kind: "account" }, { kind: "tasks", repositoryId: "123" },
      { kind: "notes", repositoryId: "123" }, group] satisfies DownloadSource[]) {
      const html = renderToStaticMarkup(<PersonalDownload sessionRef={session} source={source} />);
      expect(html).toContain('aria-label="Download my ' + source.kind + '"');
      for (const value of [session, group.roomId, group.participationId]) expect(html).not.toContain(value);
    }
    expect(send).not.toHaveBeenCalled();
  });

  it("binds account downloads to the initiating session with no repository request", async () => {
    send.mockResolvedValueOnce(Response.json(account));
    const result = await prepareDownload({ kind: "account" }, session, signal);
    expect(result.filename).toBe("nutshell-account.json");
    expect(JSON.parse(await result.file.text())).toEqual({ ...account, part: 1, hasMore: false });
    expect(send).toHaveBeenCalledWith("/api/account/download", expect.objectContaining({
      body: JSON.stringify({ kind: "account" }), headers: { "Content-Type": "application/json", "x-nutshell-session": session },
    }));
  });

  it("uses private group pagination, omitting cursors and control handles from the JSON", async () => {
    const edited = { ...message, body: "Second" };
    send.mockResolvedValueOnce(Response.json({ ...page, nextCursor: "more" }))
      .mockResolvedValueOnce(Response.json({ ...page, records: [edited] }));
    const result = await prepareDownload(group, session, signal);
    expect(result.filename).toBe("nutshell-messages.json");
    expect(result.file.type).toBe("application/json");
    expect(JSON.parse(await result.file.text())).toEqual({ ...page, records: [message, edited], part: 1, hasMore: false });
    expect(send).toHaveBeenCalledTimes(2);
    for (const [index, [url, init]] of send.mock.calls.entries()) {
      expect(url).toBe("/api/repos/123/download");
      expect(init).toMatchObject({ method: "POST", cache: "no-store", credentials: "same-origin", mode: "same-origin", redirect: "error" });
      expect(new Headers(init?.headers).get("x-nutshell-session")).toBe(session);
      expect(JSON.parse(String(init?.body))).toEqual({ kind: "messages", roomId: group.roomId,
        participationId: group.participationId, ...(index && { cursor: "more" }) });
    }
  });

  it("only continues a large download after a new request and numbers each part", async () => {
    for (let i = 1; i <= 20; i++) send.mockResolvedValueOnce(Response.json({ ...page, nextCursor: "next-" + i }));
    send.mockResolvedValueOnce(Response.json(page));
    const part = await prepareDownload(group, session, signal);
    expect(send).toHaveBeenCalledTimes(20);
    expect(part).toMatchObject({ filename: "nutshell-messages-part-1.json", count: 20, next: { cursor: "next-20", part: 2 } });
    expect(JSON.parse(await part.file.text())).toMatchObject({ part: 1, hasMore: true });
    const last = await prepareDownload(group, session, signal, part.next);
    expect(last.filename).toBe("nutshell-messages-part-2.json");
    expect(JSON.parse(await last.file.text())).toEqual({ ...page, part: 2, hasMore: false });
  });

  it("measures UTF-8 bytes and retries a limited part from its existing boundary", async () => {
    // Seven pages cross 8 MiB in UTF-8 even though the text is under three million characters.
    const records = Array.from({ length: 100 }, () => ({ ...message, body: "茶".repeat(4000) }));
    for (let i = 1; i <= 7; i++) send.mockResolvedValueOnce(Response.json({ ...page, records, nextCursor: "page-" + i }));
    send.mockResolvedValueOnce(Response.json({}, { status: 429 })).mockResolvedValueOnce(Response.json(page));
    const part = await prepareDownload(group, session, signal);
    expect(part.file.size).toBeGreaterThan(8 * 1024 * 1024);
    expect(part.count).toBe(700);
    expect(part.next).toEqual({ cursor: "page-7", part: 2 });
    await expect(prepareDownload(group, session, signal, part.next)).rejects.toThrow("Wait a minute");
    const last = await prepareDownload(group, session, signal, part.next);
    for (const [, init] of send.mock.calls.slice(7)) expect(JSON.parse(String(init?.body)).cursor).toBe("page-7");
    expect(JSON.parse(await last.file.text())).toEqual({ ...page, part: 2, hasMore: false });
  });

  it("discards incomplete files after access loss, repeated pages or a response mismatch", async () => {
    for (const bad of [Response.json({ detail: "private" }, { status: 403 }), Response.json({ ...page, nextCursor: "more" }),
      Response.json({ ...page, conversation: "direct" }), Response.json({ ...page, sessionRef: session }),
      Response.json({ ...page, repository: "other" }), Response.json(account)]) {
      send.mockResolvedValueOnce(Response.json({ ...page, nextCursor: "more" })).mockResolvedValueOnce(bad);
      await expect(prepareDownload(group, session, signal)).rejects.toThrow();
    }
    send.mockResolvedValueOnce(Response.json({ detail: "private" }, { status: 429 }));
    await expect(prepareDownload(group, session, signal)).rejects.toThrow("Wait a minute");
  });

  it("discards a late response after leaving the conversation", async () => {
    const controller = new AbortController();
    send.mockImplementationOnce(async () => {
      controller.abort();
      return Response.json({ ...page, nextCursor: "more" });
    });
    await expect(prepareDownload(group, session, controller.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(send).toHaveBeenCalledTimes(1);
  });
});
