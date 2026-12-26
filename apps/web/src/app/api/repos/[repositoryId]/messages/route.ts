import { boardCommandSchema, boardQuerySchema } from "@nutshell/core/messaging";
import { changeBoard, getBoard } from "@nutshell/server/messaging";
import { collaborationDenial, privateFailure, privateJson, readVisualBody, type RepoParams } from "../../../visual-response";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: RepoParams) {
  try {
    const { repositoryId } = await params;
    const denied = collaborationDenial(request, repositoryId);
    if (denied) return denied;
    const query = new URL(request.url).searchParams;
    if (query.size > 2 || new Set(query.keys()).size !== query.size) return privateFailure(400);
    const parsed = boardQuerySchema.safeParse(Object.fromEntries(query));
    if (!parsed.success) return privateFailure(400);
    return privateJson(await getBoard(request.headers, repositoryId, parsed.data.room, parsed.data.before));
  } catch {
    return privateFailure(503);
  }
}

export async function POST(request: Request, { params }: RepoParams) {
  try {
    const { repositoryId } = await params;
    const denied = collaborationDenial(request, repositoryId, true);
    if (denied) return denied;
    if (new URL(request.url).search) return privateFailure(400);
    const body = await readVisualBody(request, 16384);
    if (body instanceof Response) return body;
    const parsed = boardCommandSchema.safeParse(body.data);
    if (!parsed.success) return privateFailure(400);
    const result = await changeBoard(request.headers, repositoryId, parsed.data);
    if (result.status === "ok") return privateJson({ status: "ok", roomId: result.roomId });
    const status = { denied: 403, conflict: 409, limited: 429, unavailable: 404 }[result.status];
    return privateFailure(status ?? 503);
  } catch {
    return privateFailure(503);
  }
}
