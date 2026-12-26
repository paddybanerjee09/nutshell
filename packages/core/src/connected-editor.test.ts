import { expect, it } from "vitest";
import { connectedCreateSchema, connectedProposalSchema, connectedSaveSchema, isEditableVaultPath } from "./connected-editor.ts";

const source = { path: "nutshell-vault/features/calendar/CONTEXT.md", sourceRevision: "a".repeat(40) };
const preview = { ...source, action: "preview", version: 2, expectedHead: null };

it("protects reserved paths and disallows ambiguous, wildcard and excessively deep names", () => {
  expect(isEditableVaultPath(source.path)).toBe(true);
  for (const path of ["_INDEX.md", "CURRENT_TASK.md", "policies/x.md", "workflows/x.md", "X/AGENTS.md",
    "archive/x.md", "../escape.md", "%2e%2e/x.md", "a/*.md", "a/".repeat(32) + "x.md"]) {
    expect(isEditableVaultPath("nutshell-vault/" + path)).toBe(false);
  }
});

it("requires a precise proposal preview, a saved version and a digest for submission", () => {
  expect(connectedProposalSchema.parse(preview)).toEqual(preview);
  const action = { ...preview, action: "propose", digest: "e".repeat(64), expectedHead: "b".repeat(40) };
  expect(connectedProposalSchema.parse(action)).toEqual(action);
  for (const patch of [{ version: 0 }, { expectedHead: undefined }, { digest: "not-reviewed" },
    { action: "merge" }, { userId: "another" }, { changes: [] }, { sourceRevision: "0".repeat(40) }]) {
    expect(connectedProposalSchema.safeParse({ ...action, ...patch }).success).toBe(false);
  }
});

it("limits UTF-8 drafts and distinguishes an explicit rebase from an ordinary save", () => {
  const save = { ...source, version: 0, markdown: "# Review\r\n" };
  expect(connectedSaveSchema.parse(save)).toEqual(save);
  expect(connectedSaveSchema.parse({ ...save, rebase: true }).rebase).toBe(true);
  for (const markdown of ["x\0y", "\ud800", "😀".repeat(65537)]) {
    expect(connectedSaveSchema.safeParse({ ...save, markdown }).success).toBe(false);
  }
  expect(connectedCreateSchema.safeParse({ ...source, title: "New note", branch: "main" }).success).toBe(false);
});
