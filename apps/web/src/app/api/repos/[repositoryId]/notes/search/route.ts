import { searchTeamNotes } from "@nutshell/server/team-notes";
import { teamSearchHandler } from "../../../../team-request";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = teamSearchHandler("note", searchTeamNotes);
