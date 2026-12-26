import { connectionActionSchema } from "@nutshell/core/workspace-access";
import { changeGitHubConnection } from "@nutshell/server/runtime";
import { collaborationDenial, privateFailure, privateJson, readVisualBody, type RepoParams } from "../../../visual-response";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request, { params }: RepoParams) {
  try {
    const { repositoryId } = await params;
    const denied = collaborationDenial(request, repositoryId, true);
    if (denied) return denied;
    if (new URL(request.url).search) return privateFailure(400);
    const body = await readVisualBody(request, 512);
    if (body instanceof Response) return body;
    const parsed = connectionActionSchema.safeParse(body.data);
    if (!parsed.success) return privateFailure(400);
    const result = await changeGitHubConnection(request.headers, repositoryId, parsed.data);
    if (result.status === "connected" || result.status === "disconnected") return privateJson(result);
    return privateFailure({ reauthorize: 401, denied: 403, conflict: 409, unavailable: 503 }[result.status]);
  } catch {
    return privateFailure(503);
  }
}
