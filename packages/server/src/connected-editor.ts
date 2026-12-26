import { connectedCreateSchema, connectedProposalSchema, connectedSaveSchema, isEditableVaultPath } from "@nutshell/core/connected-editor";
import { loadConfig } from "./config.ts";
import { createConnectedDraft, listConnectedDrafts, readConnectedDraft, saveConnectedDraft } from "./connected-drafts.ts";
import { observeProposal, reviewProposal } from "./connected-proposals.ts";
import { withGitHubEditor } from "./runtime.ts";

const invalid = { status: "invalid" } as const;

export async function readEditor(headers: Headers, repositoryId: string, proposal: boolean, path?: string) {
  if ((proposal && !path) || (path !== undefined && !isEditableVaultPath(path))) return invalid;
  return withGitHubEditor(headers, repositoryId, async scope => {
    if (path === undefined) return listConnectedDrafts(scope);
    if (proposal) return observeProposal(scope, path);
    return readConnectedDraft(scope, path);
  });
}

export async function changeEditor(headers: Headers, repositoryId: string, action: "review" | "create" | "save", data: unknown) {
  if (headers.get("origin") !== loadConfig().origin) return null;
  const schema = { review: connectedProposalSchema, create: connectedCreateSchema, save: connectedSaveSchema }[action];
  const parsed = schema.safeParse(data);
  if (!parsed.success) return invalid;
  const input = parsed.data;
  return withGitHubEditor(headers, repositoryId, async scope => {
    if ("action" in input) return reviewProposal(scope, input);
    if ("title" in input) return createConnectedDraft(scope, input, (await scope.readTree()).paths);
    return saveConnectedDraft(scope, input, input.rebase ? (await scope.readTree()).paths : undefined);
  });
}
