import { accountDownloadRequestSchema, downloadPageSchema, workspaceDownloadRequestSchema } from "@nutshell/core/personal-download";
import { loadConfig } from "@nutshell/server/config";
import { getPersonalDownload } from "@nutshell/server/runtime";
import { emailEnabled } from "../entry-mode";
import { collaborationDenial, privateFailure, privateOriginDenial, readVisualBody, visualHeaders, type RepoParams } from "./visual-response";

export async function personalDownload(request: Request, workspace?: RepoParams) {
  try {
    let repositoryId: string | undefined;
    if (workspace) {
      repositoryId = (await workspace.params).repositoryId;
      const denied = collaborationDenial(request, repositoryId, true);
      if (denied) return denied;
    } else {
      const config = loadConfig();
      if (!emailEnabled(config)) return privateFailure();
      const denied = privateOriginDenial(request, config.origin, true);
      if (denied) return denied;
    }

    if (new URL(request.url).search) return privateFailure(400);
    const body = await readVisualBody(request, 1024);
    if (body instanceof Response) return body;
    const parsed = (workspace ? workspaceDownloadRequestSchema : accountDownloadRequestSchema).safeParse(body.data);
    if (!parsed.success) return privateFailure(400);
    const page = await getPersonalDownload(request.headers, parsed.data, repositoryId);
    if (page === "limited") return privateFailure(429);
    if (!page) return privateFailure();
    const result = downloadPageSchema.safeParse(page);
    if (!result.success || result.data.kind !== parsed.data.kind) return privateFailure(503);
    return Response.json(result.data, { headers: { ...visualHeaders, "Referrer-Policy": "no-referrer" } });
  } catch {
    return privateFailure(503);
  }
}
