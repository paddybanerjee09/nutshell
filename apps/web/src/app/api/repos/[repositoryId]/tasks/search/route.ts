import { searchTeamTasks } from "@nutshell/server/team-tasks";
import { teamSearchHandler } from "../../../../team-request";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = teamSearchHandler("task", searchTeamTasks);
