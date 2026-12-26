import { listAgents, manageAgent } from "@nutshell/server/visual-history";
import { linkedOrigin, privateFailure, privateJson, readVisualBody, type RepoParams } from "../../../visual-response";

export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: RepoParams) {
  try {
    if (!linkedOrigin()) return privateFailure();
    return privateJson(await listAgents(request.headers, (await params).repositoryId));
  } catch {
    return privateFailure(503);
  }
}

export async function POST(request: Request, { params }: RepoParams) {
  try {
    const origin = linkedOrigin();
    if (!origin) return privateFailure();
    if (request.headers.get("origin") !== origin) return privateFailure(403);
    const body = await readVisualBody(request, 512);
    if (body instanceof Response) return body;
    return privateJson(await manageAgent(request.headers, (await params).repositoryId, body.data));
  } catch {
    return privateFailure(503);
  }
}
