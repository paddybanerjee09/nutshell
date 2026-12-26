import { deleteTeamNote, teamNoteIdSchema, updateTeamNote } from "@nutshell/server/team-notes";
import { readTeamWrite, teamResponse } from "../../../../team-request";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ repositoryId: string; noteId: string }> };

async function mutateNote(request: Request, { params }: RouteContext, writeNote: typeof updateTeamNote | typeof deleteTeamNote): Promise<Response> {
  try {
    const { repositoryId, noteId } = await params;
    const write = await readTeamWrite(request, repositoryId, "note");
    if (!write.ok) return write.response;
    if (!teamNoteIdSchema.safeParse(noteId).success) {
      return teamResponse({ status: "invalid", message: "Provide a valid note ID." });
    }
    return teamResponse(await writeNote(request.headers, repositoryId, noteId, write.input));
  } catch {
    return teamResponse({ status: "unavailable" }, 503);
  }
}

export function PATCH(request: Request, context: RouteContext): Promise<Response> {
  return mutateNote(request, context, updateTeamNote);
}

export function DELETE(request: Request, context: RouteContext): Promise<Response> {
  return mutateNote(request, context, deleteTeamNote);
}
