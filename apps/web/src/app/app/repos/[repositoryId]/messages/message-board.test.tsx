import type { BoardCommand, BoardView, ChatMessage, ChatRoom } from "@nutshell/core/messaging";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { canDelete, canSend, earlierCursors, fetchRoom, groupRequest, orderedMessages, recipient, sendRequest, submitCommand } from "./message-api";
import { MessageBoard } from "./message-board";
import { MessageDialog } from "./message-dialog";
import MessagesPage from "./page";

const { config, getBoard } = vi.hoisted(() => ({ config: vi.fn(), getBoard: vi.fn() }));
vi.mock("@nutshell/server/config", () => ({ loadConfig: config }));
vi.mock("@nutshell/server/messaging", () => ({ getBoard }));
vi.mock("next/navigation", () => ({ notFound: () => { throw new Error("not-found"); } }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("../../../../brand", () => ({ SiteHeader: () => null }));

const boardId = "8b2dca24-7f58-4056-8800-81e10df37f5c";
const roomId = "abf6044c-ac6b-46f4-8b05-548cb1d6b275";
const scope = { repositoryId: "71", sessionRef: "a".repeat(43), signal: new AbortController().signal };
const params = { params: Promise.resolve({ repositoryId: scope.repositoryId }) };
const viewer = { userId: "me", githubId: "7101" };
const other = { userId: "peer", githubId: "7102" };
const room: ChatRoom = { kind: "board", id: boardId, name: "Repository board", unread: 1 };
const direct: ChatRoom = { id: roomId, name: "GitHub user 7102", kind: "direct", unread: 0 };
const message: ChatMessage = { githubId: other.githubId, sequence: 25, body: "Hello <test>", own: false, version: 1,
  createdAt: "2026-12-26T11:14:00Z", editedAt: null };
const view: BoardView = { repositoryName: "app", viewer, role: "member", lead: false, sessionRef: scope.sessionRef,
  room, rooms: [room], members: [], invited: [], people: [other], invitations: [],
  before: 25, messages: [message], readThrough: 23 };
const pair = { ...view, room: direct, rooms: [room, direct], members: [other, viewer] };
const endpoint = "/api/repos/71/messages";

beforeEach(() => {
  vi.resetAllMocks();
  config.mockReturnValue({ mode: "live", githubApp: {}, reviewMail: {} });
});

describe("repository messages", () => {
  it("renders ordered history, explicit read state, controls and escaped plain text", async () => {
    getBoard.mockResolvedValueOnce({ ...view, messages: [message, { ...message, sequence: 24, own: true, body: "Before" }] });
    const html = renderToStaticMarkup(await MessagesPage(params));
    for (const expected of ["Repository board", "Load earlier messages", "Mark as read", "1 unread", "Hello &lt;test&gt;",
      "New direct message", "New group", "Edit message", "Delete message", 'aria-label="Message"']) expect(html).toContain(expected);
    expect(html.indexOf("Before")).toBeLessThan(html.indexOf("Unread messages"));
    expect(html.indexOf("Unread messages")).toBeLessThan(html.indexOf("Hello"));
    expect(html).toContain('<ol class="messages-log"');
    expect(html).not.toContain('role="log"');
    expect(html).not.toContain(scope.sessionRef);
  });

  it("keeps a viewer read-only and denies fixtures and missing access", async () => {
    const html = renderToStaticMarkup(<MessageBoard repositoryId="71" initial={{ ...view, role: "viewer" }} />);
    expect(html).toContain("read-only access");
    expect(html).not.toMatch(/<textarea|New direct message|New group|Delete message|Edit message/);
    getBoard.mockResolvedValueOnce(null);
    await expect(MessagesPage(params)).rejects.toThrow("not-found");
    config.mockReturnValue({ mode: "fixture" });
    await expect(MessagesPage(params)).rejects.toThrow("not-found");
    expect(getBoard).toHaveBeenCalledOnce();
  });

  it("labels UTC days once each and explains an empty conversation for the current audience", () => {
    const render = (board: BoardView) => renderToStaticMarkup(<MessageBoard repositoryId="71" initial={board} />);
    const history = render({ ...view, messages: [message, { ...message, sequence: 26 },
      { ...message, sequence: 27, createdAt: "2026-12-27T00:01:00Z" }] });
    expect(history.match(/class="messages-date"/gu)).toHaveLength(2);
    expect(history).toContain("00:01");
    expect(render({ ...view, messages: [] })).toContain("Post a question");
    expect(render({ ...view, messages: [], role: "viewer" })).not.toContain("Post a question");
    expect(render({ ...pair, messages: [] })).toContain("Only you and your teammate");
  });

  it("limits group controls to the lead and moderation to the shared board", () => {
    const group: BoardView = { ...pair, role: "owner", room: { ...direct, kind: "group", name: "Sketches" } };
    function controls(lead: boolean) {
      return renderToStaticMarkup(<MessageDialog board={{ ...group, lead }} state={{ kind: "members" }}
        busy={false} error="" run={vi.fn()} change={vi.fn()} creation={null} discardCreation={vi.fn()} />);
    }
    expect(controls(false)).toContain("Leave group");
    expect(controls(false)).not.toMatch(/Remove GitHub user|Rename group/);
    expect(controls(true)).toContain("Remove GitHub user 7102");
    expect(canDelete(group, message)).toBe(false);
    expect(canDelete({ ...pair, role: "owner" }, message)).toBe(false);
    expect(canDelete({ ...view, role: "manager" }, message)).toBe(true);
    expect(canSend({ ...pair, members: [viewer] })).toBe(false);
  });

  it("uses the latest version per sequence and retains deletion markers", () => {
    const deleted = { ...message, body: null, version: 2 };
    const first = { ...message, sequence: 24 };
    expect(orderedMessages([deleted, first, message])).toEqual([first, deleted]);
  });

  it("returns from an earlier page to its frozen sequence range even after another arrival", async () => {
    const previous = { ...view, before: 51, messages: [{ ...message, sequence: 51 }, { ...message, sequence: 100 }] };
    const cursors = earlierCursors(previous, []);
    expect(cursors).toEqual([101, 51]);
    const request = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(previous));
    await fetchRoom(scope, boardId, cursors.slice(0, -1).at(-1), request);
    expect(request).toHaveBeenCalledWith(endpoint + "?room=" + boardId + "&before=101", expect.anything());
    expect(earlierCursors(previous, [101])).toEqual(cursors);
  });

  it("preserves the normalized group request after a lost response and failed refresh", async () => {
    const command = groupRequest("  Studio  ", null);
    const request = vi.fn<typeof fetch>().mockRejectedValueOnce(new Error("lost acknowledgement"))
      .mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(Response.json({ status: "ok", roomId }));
    expect(await submitCommand(scope, command, request)).toEqual({ status: "unavailable" });
    expect(await fetchRoom(scope, boardId, undefined, request)).toEqual({ status: "unavailable" });
    const html = renderToStaticMarkup(<MessageDialog board={view} state={{ kind: "create" }} busy={false} error=""
      run={vi.fn()} change={vi.fn()} creation={command} discardCreation={vi.fn()} />);
    expect(html).toContain('value="Studio"');
    expect(html).toContain("Retry creation");
    expect(html).toContain("Discard request");
    expect(await submitCommand(scope, groupRequest("", command), request)).toEqual({ status: "ok", roomId });
    expect(request.mock.calls[0]).toEqual(request.mock.calls[2]);
  });

  it("binds queued group sends to one participation and removals to a reviewed state", async () => {
    const participationId = crypto.randomUUID();
    const group: BoardView = { ...pair, room: { ...direct, kind: "group" }, participationId };
    const send = sendRequest(group, "Welcome", null);
    expect(send.participationId).toBe(participationId);
    expect(sendRequest(group, "ignored", send)).toBe(send);
    expect(sendRequest(pair, "Hi", null)).not.toHaveProperty("participationId");
    const request = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({ status: "ok" }));
    for (const expectedState of ["joined", "invited"] as const) {
      const command = { action: "remove" as const, roomId, userId: other.userId, expectedState };
      expect(await submitCommand(scope, command, request)).toEqual({ status: "ok" });
      expect(request).toHaveBeenLastCalledWith(endpoint, expect.objectContaining({ body: JSON.stringify(command) }));
    }
  });

  it("rejects a changed account, disappeared room, fallback selection and lost access without retaining content", async () => {
    const request = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ ...pair, sessionRef: "b".repeat(43) }))
      .mockResolvedValueOnce(Response.json({ ...pair, rooms: [room] }))
      .mockResolvedValueOnce(Response.json(view))
      .mockResolvedValueOnce(new Response("private", { status: 403 }))
      .mockResolvedValueOnce(new Response("private", { status: 503 }));
    for (let n = 0; n < 4; n++) expect(await fetchRoom(scope, roomId, 25, request)).toEqual({ status: "denied" });
    expect(await fetchRoom(scope, roomId, 25, request)).toEqual({ status: "unavailable" });
    expect(request).toHaveBeenCalledWith(endpoint + "?room=" + roomId + "&before=25", expect.objectContaining({
      cache: "no-store", credentials: "same-origin", redirect: "error",
    }));
  });

  it("pins a retry to the exact DM peer, account, conversation and nonce", async () => {
    const command: BoardCommand = { action: "send", nonce: crypto.randomUUID(), roomId, body: "Hi", ...recipient(pair) };
    const request = vi.fn<typeof fetch>().mockRejectedValueOnce(new Error("lost acknowledgement"))
      .mockResolvedValueOnce(Response.json({ status: "ok" }));
    expect(await submitCommand(scope, command, request)).toEqual({ status: "unavailable" });
    expect(await submitCommand(scope, command, request)).toEqual({ status: "ok" });
    expect(request.mock.calls[0]).toEqual(request.mock.calls[1]);
    expect(request).toHaveBeenCalledWith(endpoint, expect.objectContaining({
      method: "POST", headers: { "Content-Type": "application/json", "x-nutshell-session": scope.sessionRef },
      body: JSON.stringify({ action: "send", roomId, body: "Hi", nonce: command.nonce, targetUserId: other.userId }),
    }));
    expect(await submitCommand({ ...scope, sessionRef: "" }, command, request)).toEqual({ status: "denied" });
    expect(request).toHaveBeenCalledTimes(2);
  });
});
