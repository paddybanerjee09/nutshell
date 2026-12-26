import { z } from "zod";
import type { WorkspaceRole } from "./workspace-access.ts";

export const roomKinds = ["board", "direct", "group"] as const;
const roomId = z.uuid();
const userId = z.string().min(1).max(128).regex(/^[^\p{C}\s]+$/u);
const sequence = z.int().positive().max(2_147_483_647);
const content = z.string().trim().min(1).max(4000)
  .refine(value => value.isWellFormed() && !/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(value));
const name = z.string().trim().min(1).max(64).refine(value => value.isWellFormed() && !/[\p{Cc}\p{Cf}]/u.test(value));
export const boardQuerySchema = z.strictObject({ room: roomId.optional(), before: z.string().regex(/^[1-9]\d{0,9}$/u)
  .transform(Number).pipe(z.int().positive().max(2_147_483_648)).optional() }).refine(value => !value.before || value.room);
export const boardCommandSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("direct"), userId }),
  z.strictObject({ action: z.literal("create"), name, nonce: z.uuid() }),
  z.strictObject({ action: z.literal("invite"), roomId, userId }),
  z.strictObject({ action: z.literal("remove"), roomId, userId, expectedState: z.enum(["invited", "joined"]) }),
  z.strictObject({ action: z.literal("accept"), roomId }),
  z.strictObject({ action: z.literal("decline"), roomId }),
  z.strictObject({ action: z.literal("leave"), roomId }),
  z.strictObject({ action: z.literal("rename"), roomId, name }),
  z.strictObject({ action: z.literal("send"), roomId, body: content, nonce: z.uuid(),
    targetUserId: userId.optional(), participationId: z.uuid().optional() }),
  z.strictObject({ action: z.literal("edit"), roomId, sequence, body: content, version: sequence, targetUserId: userId.optional() }),
  z.strictObject({ action: z.literal("delete"), roomId, sequence, version: sequence }),
  z.strictObject({ action: z.literal("read"), roomId, sequence }),
]);
export type BoardCommand = z.infer<typeof boardCommandSchema>;
export type BoardResult = { status: "ok"; roomId?: string } | { status: "denied" | "conflict" | "unavailable" | "limited" };
export type ChatPerson = { userId: string; githubId: string };
export type ChatRoom = { id: string; kind: typeof roomKinds[number]; name: string; unread: number };
export type ChatMessage = {
  sequence: number; body: string | null; version: number; createdAt: string; editedAt: string | null;
  githubId: string; own: boolean;
};
export type BoardView = {
  repositoryName: string; sessionRef: string; viewer: ChatPerson; role: WorkspaceRole;
  people: ChatPerson[]; rooms: ChatRoom[]; invitations: { roomId: string; name: string }[];
  room: ChatRoom; participationId?: string; lead: boolean; members: ChatPerson[]; invited: ChatPerson[];
  messages: ChatMessage[]; before: number | null; readThrough: number;
};
