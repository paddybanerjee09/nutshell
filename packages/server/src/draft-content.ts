import { createHash } from "node:crypto";

export const maxNewDrafts = 5_000;

export type MarkdownDraft = {
  path: string;
  markdown: string;
  sourceRevision: string;
  sourceBlob: string | null;
  version: number;
  updatedAt: string;
};

export function serializeDraft({ path, markdown, sourceRevision, sourceBlob, version, updatedAt }:
  Omit<MarkdownDraft, "updatedAt"> & { updatedAt: Date }): MarkdownDraft {
  return { path, markdown, sourceRevision, sourceBlob, version, updatedAt: updatedAt.toISOString() };
}

export function draftSourceBlob(markdown: string) {
  return createHash("sha256").update(markdown, "utf8").digest("hex");
}

export function draftTargetAbsent(files: readonly (string | { path: string })[], path: string) {
  const target = path.toLowerCase();
  return !files.some(file => {
    const existing = (typeof file === "string" ? file : file.path).toLowerCase();
    return existing === target || existing.startsWith(target + "/") || target.startsWith(existing + "/");
  });
}

export function starterMarkdown(path: string, title: string) {
  return [
    "---", `id: note-${draftSourceBlob(path)}`, `date: ${new Date().toISOString().slice(0, 10)}`,
    "status: active", "tags: [note]", "---", "", `# ${title}`, "",
    "## Context", "", "## Decision", "", "## Consequences", "", "## Affected files", "",
  ].join("\n");
}
