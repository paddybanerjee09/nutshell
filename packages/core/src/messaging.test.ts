import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { boardCommandSchema, boardQuerySchema } from "./messaging.ts";
import { canInWorkspace } from "./workspace-access.ts";

const roomId = randomUUID();
const nonce = randomUUID();
const send = { action: "send", roomId, nonce, body: "Layout\nreview" };

it("requires a room and positive bounded position for earlier history", () => {
  expect(boardQuerySchema.parse({})).toEqual({});
  expect(boardQuerySchema.parse({ room: roomId, before: "10" })).toEqual({ room: roomId, before: 10 });
  expect(boardQuerySchema.parse({ room: roomId, before: "2147483648" }).before).toBe(2_147_483_648);
  expect(boardCommandSchema.safeParse({ action: "read", roomId, sequence: 2_147_483_648 }).success).toBe(false);
  for (const query of [{ room: "repo" }, { before: "30" }, { room: roomId, before: "0" },
    { room: roomId, before: "2147483649" }, { room: roomId, userId: "owner" }]) {
    expect(boardQuerySchema.safeParse(query).success).toBe(false);
  }
});

it("requires a client send ID and bounded plain text, with no client authorship or access flags", () => {
  expect(boardCommandSchema.parse(send)).toEqual(send);
  expect(boardCommandSchema.safeParse({ ...send, body: "Label\tvalue" }).success).toBe(true);
  for (const changes of [{ body: " " }, { body: "a".repeat(4001) }, { body: "a\u0000" }, { body: "x\u202ey" },
    { body: "a\rb" }, { body: "a\u0085b" },
    { nonce: "" }, { authorId: "someone" }, { lead: true }, { userId: "target" }, { attachment: "file" }]) {
    expect(boardCommandSchema.safeParse({ ...send, ...changes }).success).toBe(false);
  }
});

it("requires versions on edits and deletion and rejects impersonation and invisible names", () => {
  expect(boardCommandSchema.safeParse({ action: "edit", roomId, sequence: 1, body: "edit" }).success).toBe(false);
  expect(boardCommandSchema.safeParse({ action: "delete", roomId, sequence: 1, version: 0 }).success).toBe(false);
  expect(boardCommandSchema.safeParse({ action: "accept", roomId, userId: "another" }).success).toBe(false);
  expect(boardCommandSchema.safeParse({ action: "create", name: "\u200b", nonce }).success).toBe(false);
});

it("checks the expected membership state and group participation syntax", () => {
  const remove = { action: "remove", roomId, userId: "guest" };
  expect(boardCommandSchema.safeParse(remove).success).toBe(false);
  expect(boardCommandSchema.safeParse({ ...remove, expectedState: "joined" }).success).toBe(true);
  expect(boardCommandSchema.safeParse({ ...remove, expectedState: "invited" }).success).toBe(true);
  expect(boardCommandSchema.safeParse({ ...send, participationId: "guest" }).success).toBe(false);
});

it("allows contacts among contributors without conferring participation", () => {
  for (const role of ["owner", "manager", "member", "viewer"] as const) {
    expect(canInWorkspace(role, "contact")).toBe(role !== "viewer");
    expect(canInWorkspace(role, "message")).toBe(false);
    expect(canInWorkspace(role, "manage-group", { groupLead: true })).toBe(false);
  }
});
