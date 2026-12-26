import { createTeamNote, listTeamNotes } from "@nutshell/server/team-notes";
import { readTeamWrite, teamRequestDenial, teamResponse } from "../../../team-request";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ repositoryId: string }> };

export async function GET(request: Request, { params }: RouteContext): Promise<Response> {
  try {
    const { repositoryId } = await params;
    const denial = teamRequestDenial(request, repositoryId);
    if (denial) return denial;
    return teamResponse(await listTeamNotes(request.headers, repositoryId));
  } catch {
    return teamResponse({ status: "unavailable" }, 503);
  }
}

export async function POST(request: Request, { params }: RouteContext): Promise<Response> {
  try {
    const { repositoryId } = await params;
    const write = await readTeamWrite(request, repositoryId, "note");
    if (!write.ok) return write.response;
    return teamResponse(await createTeamNote(request.headers, repositoryId, write.input));
  } catch {
    return teamResponse({ status: "unavailable" }, 503);
  }
}
