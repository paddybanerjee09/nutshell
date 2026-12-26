import { readFixtureHistoryMemory } from "@nutshell/server/fixture-history";
import { fixtureReadDenial } from "../../../../fixture-read";
import { linkedOrigin, privateFailure, privateJson } from "../../../../visual-response";
import { getOriginalMemory } from "@nutshell/server/visual-history";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const headers = { "Cache-Control": "private, no-store", "X-Nutshell-Provider": "fixture" };

export async function GET(request: Request, { params }: { params: Promise<{ repositoryId: string; changeId: string }> }): Promise<Response> {
  try {
    const paths = new URL(request.url).searchParams.getAll("path");
    if (linkedOrigin()) {
      const { repositoryId, changeId } = await params;
      return privateJson(paths.length === 1 ? await getOriginalMemory(request.headers, repositoryId, changeId, paths[0]!) : null);
    }
    const denial = fixtureReadDenial();
    if (denial) return denial;
    const { repositoryId, changeId } = await params;
    const memory = paths.length === 1 && paths[0] ? await readFixtureHistoryMemory(request.headers, repositoryId, changeId, paths[0]) : null;
    return memory ? Response.json(memory, { headers }) : Response.json({ status: "unavailable" }, { status: 404, headers });
  } catch {
    return privateFailure(503);
  }
}
