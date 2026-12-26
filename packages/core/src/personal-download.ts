import { z } from "zod";
import { roomKinds } from "./messaging.ts";
import { teamNoteContentSchema } from "./team-note-content.ts";
import { teamTaskStatuses } from "./team-search.ts";

export const personalDownloadFormat = "nutshell.personal.v1" as const;
const cursor = z.string().regex(/^[A-Za-z0-9_-]{1,256}$/u).optional();
export const accountDownloadRequestSchema = z.strictObject({ kind: z.literal("account") });
export const workspaceDownloadRequestSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("tasks"), cursor }),
  z.strictObject({ kind: z.literal("notes"), cursor }),
  z.strictObject({ kind: z.literal("messages"), roomId: z.uuid(), participationId: z.uuid().optional(), cursor }),
]);
export type WorkspaceDownloadRequest = z.infer<typeof workspaceDownloadRequestSchema>;
export type DownloadRequest = WorkspaceDownloadRequest | z.infer<typeof accountDownloadRequestSchema>;

// Each page has an explicit public shape. Check it again at the HTTP boundary
// so adding a database field cannot silently add it to a personal download.
const instant = z.iso.datetime();
const version = z.int().positive();
const format = { format: z.literal(personalDownloadFormat), exportedAt: instant };
const workspace = { ...format, repository: z.string().min(1), nextCursor: cursor };
const dated = { createdAt: instant, updatedAt: instant };
const work = { ...dated, version, title: z.string() };
const login = z.strictObject({
  current: z.boolean(), browser: z.enum(["Browser", "Chrome", "Edge", "Firefox", "Safari"]), createdAt: instant, expiresAt: instant,
});
const profile = z.strictObject({
  ...dated, name: z.string(), timeZone: z.string(), email: z.string().nullable(),
  githubLinked: z.boolean(), githubId: z.string().regex(/^[1-9]\d{0,15}$/u).nullable(),
  sessions: z.array(login).min(1).max(50), sessionsTruncated: z.boolean(),
});
const task = z.strictObject({
  ...work, description: z.string(), assignedToMe: z.boolean(), deadline: z.iso.date().nullable(), status: z.enum(teamTaskStatuses),
  blocker: z.string().nullable(), entityIds: z.array(z.string()), issueNumbers: z.array(version), pullRequestNumbers: z.array(version),
});
const note = z.strictObject({ ...work, content: teamNoteContentSchema });
const message = z.strictObject({ version, body: z.string(), createdAt: instant, editedAt: instant.nullable() });

export const downloadPageSchema = z.discriminatedUnion("kind", [
  z.strictObject({ ...format, kind: z.literal("account"), records: z.array(profile).length(1) }),
  z.strictObject({ ...workspace, kind: z.literal("tasks"), records: z.array(task).max(100) }),
  z.strictObject({ ...workspace, kind: z.literal("notes"), records: z.array(note).max(40) }),
  z.strictObject({ ...workspace, kind: z.literal("messages"), conversation: z.enum(roomKinds), records: z.array(message).max(100) }),
]);
export type DownloadPage = z.infer<typeof downloadPageSchema>;
