import { readFixtureProductHistory } from "@nutshell/server/fixture-history";
import { fixtureReadDenial } from "../../../fixture-read";
import { linkedOrigin, privateFailure, privateJson } from "../../../visual-response";
import { getVisualHistory } from "@nutshell/server/visual-history";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const headers = { "Cache-Control": "private, no-store", "X-Nutshell-Provider": "fixture" };

export async function GET(request: Request, { params }: { params: Promise<{ repositoryId: string }> }): Promise<Response> {
  try {
    if (linkedOrigin()) {
      const query = new URL(request.url).searchParams;
      return privateJson(await getVisualHistory(request.headers, (await params).repositoryId,
        query.get("before") ?? undefined, query.get("entity") ?? undefined));
    }
    const denial = fixtureReadDenial();
    if (denial) return denial;
    const { repositoryId } = await params;
    const history = await readFixtureProductHistory(request.headers, repositoryId);
    return history ? Response.json(history, { headers }) : Response.json({ status: "unavailable" }, { status: 404, headers });
  } catch {
    return privateFailure(503);
  }
}
