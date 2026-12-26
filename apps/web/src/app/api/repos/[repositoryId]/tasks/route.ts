import { createTeamTask, listTeamTasks, teamTaskIdSchema } from "@nutshell/server/team-tasks";
import { readTeamWrite, teamRequestDenial, teamResponse } from "../../../team-request";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ repositoryId: string }> };

export async function GET(request: Request, { params }: RouteContext): Promise<Response> {
  try {
    const { repositoryId } = await params;
    const denial = teamRequestDenial(request, repositoryId);
    if (denial) return denial;
    const query = new URL(request.url).searchParams;
    if (!query.size) return teamResponse(await listTeamTasks(request.headers, repositoryId));
    const focus = teamTaskIdSchema.safeParse(query.get("task"));
    if (query.size !== 1 || !focus.success) {
      return teamResponse({ status: "invalid", message: "Provide one valid task ID." });
    }
    return teamResponse(await listTeamTasks(request.headers, repositoryId, focus.data));
  } catch {
    return teamResponse({ status: "unavailable" }, 503);
  }
}

export async function POST(request: Request, { params }: RouteContext): Promise<Response> {
  try {
    const { repositoryId } = await params;
    const write = await readTeamWrite(request, repositoryId, "task");
    if (!write.ok) return write.response;
    return teamResponse(await createTeamTask(request.headers, repositoryId, write.input));
  } catch {
    return teamResponse({ status: "unavailable" }, 503);
  }
}
