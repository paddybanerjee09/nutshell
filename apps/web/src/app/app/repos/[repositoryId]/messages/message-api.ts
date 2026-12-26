import { boardCommandSchema, type BoardCommand, type BoardResult, type BoardView, type ChatMessage } from "@nutshell/core/messaging";
import { canInWorkspace } from "@nutshell/core/workspace-access";

type RequestScope = { repositoryId: string; sessionRef: string; signal: AbortSignal };
type BoardResponse = { status: "ready"; board: BoardView } | { status: "denied" | "unavailable" };
export type GroupRequest = Extract<BoardCommand, { action: "create" }>;
export type SendRequest = Extract<BoardCommand, { action: "send" }>;

export function groupRequest(name: string, pending: GroupRequest | null): GroupRequest {
  return pending ?? { action: "create", name: name.trim(), nonce: crypto.randomUUID() };
}

export function sendRequest(board: BoardView, body: string, pending: SendRequest | null): SendRequest {
  return pending ?? { action: "send", roomId: board.room.id, body, nonce: crypto.randomUUID(), ...recipient(board),
    ...(board.room.kind === "group" ? { participationId: board.participationId } : {}) };
}

export function earlierCursors(board: BoardView, cursors: number[]) {
  const latest = board.messages.at(-1);
  if (!latest || !board.before) return cursors;
  // Freeze the latest page on the first backward step so newer arrivals don't
  // shift its first message past the boundary when returning to it.
  return [...(cursors.length ? cursors : [latest.sequence + 1]), board.before];
}

export function orderedMessages(messages: ChatMessage[]) {
  const latest = new Map<number, ChatMessage>();
  for (const message of messages) {
    if ((latest.get(message.sequence)?.version ?? 0) < message.version) latest.set(message.sequence, message);
  }
  return [...latest.values()].sort((a, b) => a.sequence - b.sequence);
}

export function recipient(board: BoardView) {
  if (board.room.kind !== "direct") return {};
  return { targetUserId: board.members.find(person => person.userId !== board.viewer.userId)?.userId };
}

export function canSend(board: BoardView) {
  if (board.room.kind === "board") return canInWorkspace(board.role, "post");
  const participant = board.members.some(person => person.userId === board.viewer.userId);
  return board.room.kind === "group" ? canInWorkspace(board.role, "participate-group", { participant })
    : Boolean(recipient(board).targetUserId) && canInWorkspace(board.role, "message", { participant });
}

export function canDelete(board: BoardView, message: ChatMessage) {
  return message.body !== null && ((message.own && canSend(board))
    || (board.room.kind === "board" && canInWorkspace(board.role, "moderate")));
}

function endpoint(repositoryId: string) {
  return "/api/repos/" + encodeURIComponent(repositoryId) + "/messages";
}

const options = { cache: "no-store", credentials: "same-origin", redirect: "error" } as const;

export async function fetchRoom(scope: RequestScope, roomId: string, before?: number, request = fetch): Promise<BoardResponse> {
  const query = new URLSearchParams({ room: roomId });
  if (before) query.set("before", String(before));
  try {
    const response = await request(endpoint(scope.repositoryId) + "?" + query, { ...options, signal: scope.signal });
    if ([401, 403, 404].includes(response.status)) return { status: "denied" };
    if (!response.ok) return { status: "unavailable" };
    const board: BoardView = await response.json();
    if (!scope.sessionRef || board.sessionRef !== scope.sessionRef || board.room.id !== roomId
      || !board.rooms.some(room => room.id === roomId)) return { status: "denied" };
    return { status: "ready", board: { ...board, messages: orderedMessages(board.messages) } };
  } catch {
    return { status: "unavailable" };
  }
}

export async function submitCommand(scope: RequestScope, command: BoardCommand, request = fetch): Promise<BoardResult> {
  if (!scope.sessionRef) return { status: "denied" };
  const parsed = boardCommandSchema.safeParse(command);
  if (!parsed.success) return { status: "conflict" };
  try {
    const response = await request(endpoint(scope.repositoryId), {
      ...options, method: "POST", signal: scope.signal,
      headers: { "Content-Type": "application/json", "x-nutshell-session": scope.sessionRef },
      body: JSON.stringify(parsed.data),
    });
    if ([401, 403, 404].includes(response.status)) return { status: "denied" };
    if ([400, 409].includes(response.status)) return { status: "conflict" };
    if (response.status === 429) return { status: "limited" };
    if (!response.ok) return { status: "unavailable" };
    const result: BoardResult = await response.json();
    return result.status === "ok" ? result : { status: "unavailable" };
  } catch {
    return { status: "unavailable" };
  }
}
