import { getVisualReview } from "@nutshell/server/visual-history";
import { collaborationDenial, privateFailure, privateJson, type RepoParams } from "../../../visual-response";

export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: RepoParams) {
  try {
    const { repositoryId } = await params;
    const denial = collaborationDenial(request, repositoryId);
    if (denial) return denial;
    const query = new URL(request.url).searchParams;
    const value = query.get("pull") ?? "";
    if (!/^[A-Za-z0-9_-]{43}$/u.test(request.headers.get("x-nutshell-session") ?? "") ||
        query.size !== 1 || !/^[1-9]\d{0,15}$/u.test(value) || !Number.isSafeInteger(Number(value))) return privateFailure();
    return privateJson(await getVisualReview(request.headers, repositoryId, Number(value)));
  } catch {
    return privateFailure(503);
  }
}
