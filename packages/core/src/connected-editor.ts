import { z } from "zod";
import { literalPath } from "./repo-snapshot.ts";
import { isNewVaultNotePath } from "./vault.ts";

const revision = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u).refine(value => !/^0+$/u.test(value));
const bounded = (size: number) => z.string().max(size).refine(value =>
  value.isWellFormed() && !value.includes("\0") && new TextEncoder().encode(value).length <= size);
export function isEditableVaultPath(path: string) {
  return literalPath.safeParse(path).success && isNewVaultNotePath(path) && path.split("/").length <= 32 &&
    !/^nutshell-vault\/(workflows|policies)\//iu.test(path) && !/\/agents\.md$/iu.test(path) &&
    new TextEncoder().encode(path).length <= 512;
}
export const editorPath = z.string().refine(isEditableVaultPath);
const source = { path: editorPath, sourceRevision: revision };
const version = z.int().nonnegative().max(2_147_483_646);
export const connectedCreateSchema = z.strictObject({ ...source, title: z.string().trim().min(1).max(160) });
export const connectedSaveSchema = z.strictObject({
  ...source, markdown: bounded(256 * 1024), version, rebase: z.literal(true).optional(),
});
const target = { ...source, version: version.positive(), expectedHead: revision.nullable() };
export const connectedProposalSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("preview"), ...target }),
  z.strictObject({ action: z.literal("propose"), ...target, digest: z.string().regex(/^[a-f0-9]{64}$/u) }),
]);

export type EditorAction = z.infer<typeof connectedProposalSchema>;
export type ConnectedProposal = {
  id: string; path: string; branch: string; status: "open" | "merged" | "closed";
  baseRevision: string; draftVersion: number; headRevision: string; mergeRevision: string | null; url: string;
};
