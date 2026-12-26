import { readFixtureProductHistory } from "@nutshell/server/fixture-history";
import { fixtureReadDenial } from "../../../fixture-read";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const headers = { "Cache-Control": "private, no-store", "X-Nutshell-Provider": "fixture" };

export async function GET(request: Request, { params }: { params: Promise<{ repositoryId: string }> }): Promise<Response> {
  const denial = fixtureReadDenial();
  if (denial) return denial;
  try {
    const { repositoryId } = await params;
    const history = await readFixtureProductHistory(request.headers, repositoryId);
    return history ? Response.json(history, { headers }) : Response.json({ status: "unavailable" }, { status: 404, headers });
  } catch {
    return Response.json({ status: "unavailable" }, { status: 503, headers });
  }
}
