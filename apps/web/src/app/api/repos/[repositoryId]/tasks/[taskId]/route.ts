import { deleteTeamTask, teamTaskIdSchema, updateTeamTask } from "@nutshell/server/team-tasks";
import { readTeamWrite, teamResponse } from "../../../../team-request";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ repositoryId: string; taskId: string }> };

async function mutateTask(request: Request, { params }: RouteContext, writeTask: typeof updateTeamTask | typeof deleteTeamTask): Promise<Response> {
  try {
    const { repositoryId, taskId } = await params;
    const write = await readTeamWrite(request, repositoryId, "task");
    if (!write.ok) return write.response;
    if (!teamTaskIdSchema.safeParse(taskId).success) {
      return teamResponse({ status: "invalid", message: "Provide a valid task ID." });
    }
    return teamResponse(await writeTask(request.headers, repositoryId, taskId, write.input));
  } catch {
    return teamResponse({ status: "unavailable" }, 503);
  }
}

export function PATCH(request: Request, context: RouteContext): Promise<Response> {
  return mutateTask(request, context, updateTeamTask);
}

export function DELETE(request: Request, context: RouteContext): Promise<Response> {
  return mutateTask(request, context, deleteTeamTask);
}
