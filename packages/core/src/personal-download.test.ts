import { describe, expect, it } from "vitest";
import { accountDownloadRequestSchema, downloadPageSchema, personalDownloadFormat, workspaceDownloadRequestSchema } from "./personal-download.ts";

const date = "2026-03-01T10:30:00.000Z";
const roomId = "60ef56f0-905a-4348-b07c-65d7aec3fbbb";
const stamp = { format: personalDownloadFormat, exportedAt: date };
const login = { browser: "Firefox", current: true, createdAt: date, expiresAt: date };
const profile = { name: "Alex", timeZone: "UTC", email: null, githubLinked: false, githubId: null,
  createdAt: date, updatedAt: date, sessions: [login], sessionsTruncated: false };

describe("personal data format", () => {
  it("does not accept caller-selected accounts, access or arbitrary file paths", () => {
    expect(accountDownloadRequestSchema.safeParse({ kind: "account" }).success).toBe(true);
    for (const field of [{ userId: "someone" }, { cursor: "from-team" }, { file: "name.json" }, { repositoryId: "1001" }]) {
      expect(accountDownloadRequestSchema.safeParse({ kind: "account", ...field }).success).toBe(false);
    }
    expect(workspaceDownloadRequestSchema.safeParse({ kind: "messages", roomId, cursor: "part-two" }).success).toBe(true);
    for (const input of [{ kind: "messages" }, { kind: "account" }, { kind: "tasks", roomId }, { kind: "notes", viewer: "owner" },
      { kind: "messages", roomId, cursor: "a".repeat(257) }, { kind: "tasks", cursor: "../path" }]) {
      expect(workspaceDownloadRequestSchema.safeParse(input).success).toBe(false);
    }
  });

  it("refuses credentials, control references and device identifiers even when nested", () => {
    const data = { ...stamp, kind: "account", records: [profile] };
    expect(downloadPageSchema.parse(data)).toEqual(data);
    for (const privateField of ["token", "id", "ipAddress", "userAgent", "ref"]) {
      const records = [{ ...profile, sessions: [{ ...login, [privateField]: "private" }] }];
      expect(downloadPageSchema.safeParse({ ...data, records }).success).toBe(false);
    }
    expect(downloadPageSchema.safeParse({ ...data, records: [profile, profile] }).success).toBe(false);
    expect(downloadPageSchema.safeParse({ ...data, nextCursor: "more" }).success).toBe(false);
  });

  it("rejects oversized pages, conversation identifiers, author details and deleted message bodies", () => {
    const row = { body: "First post", createdAt: date, version: 1, editedAt: null };
    const page = { ...stamp, kind: "messages", repository: "team/app", conversation: "direct", records: [row] };
    expect(downloadPageSchema.parse(page)).toEqual(page);
    for (const extra of [{ roomId }, { records: [row, { ...row, authorId: "who" }] },
      { records: [{ ...row, body: null }] }, { records: Array(101).fill(row) }]) {
      expect(downloadPageSchema.safeParse({ ...page, ...extra }).success).toBe(false);
    }
  });
});
