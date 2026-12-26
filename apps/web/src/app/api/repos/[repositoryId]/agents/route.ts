import { listAgents, manageAgent } from "@nutshell/server/visual-history";
import { collaborationDenial, privateFailure, privateJson, readVisualBody, type RepoParams } from "../../../visual-response";

export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: RepoParams) {
  try {
    const { repositoryId } = await params;
    const denial = collaborationDenial(request, repositoryId);
    if (denial) return denial;
    if (!/^[A-Za-z0-9_-]{43}$/u.test(request.headers.get("x-nutshell-session") ?? "")) return privateFailure();
    return privateJson(await listAgents(request.headers, repositoryId));
  } catch {
    return privateFailure(503);
  }
}

export async function POST(request: Request, { params }: RepoParams) {
  try {
    const { repositoryId } = await params;
    const denial = collaborationDenial(request, repositoryId, true);
    if (denial) return denial;
    const body = await readVisualBody(request, 512);
    if (body instanceof Response) return body;
    return privateJson(await manageAgent(request.headers, repositoryId, body.data));
  } catch {
    return privateFailure(503);
  }
}
