import { notificationCommandSchema, notificationCursorSchema } from "@nutshell/core/task-notifications";
import { workspaceRequestSchema } from "@nutshell/core/workspace-access";
import { changeTaskInbox, countUnreadTasks, getTaskInbox } from "@nutshell/server/task-notifications";
import { linkedOrigin, privateFailure, privateJson, readVisualBody, type RepoParams } from "../../../visual-response";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function denial(request: Request, repositoryId: string, write = false) {
  const origin = linkedOrigin();
  if (!origin || !workspaceRequestSchema.shape.repositoryId.safeParse(repositoryId).success) return privateFailure();
  const from = request.headers.get("origin");
  const site = request.headers.get("sec-fetch-site");
  if ((request.headers.get("host") ?? new URL(request.url).host) !== new URL(origin).host ||
      ((write || from !== null) && from !== origin) ||
      (site && site !== "same-origin" && (write || site !== "none")) ||
      (write && !/^[A-Za-z0-9_-]{43}$/u.test(request.headers.get("x-nutshell-session") ?? ""))) return privateFailure(403);
  return null;
}

export async function GET(request: Request, { params }: RepoParams) {
  try {
    const { repositoryId } = await params;
    const denied = denial(request, repositoryId);
    if (denied) return denied;
    const query = new URL(request.url).searchParams;
    if (!query.size) return privateJson(await getTaskInbox(request.headers, repositoryId));
    if (query.size !== 1) return privateFailure(400);
    if (query.get("count") === "1") {
      const unread = await countUnreadTasks(request.headers, repositoryId);
      return unread === null ? privateFailure() : privateJson({ unread });
    }
    const cursor = notificationCursorSchema.safeParse(query.get("before"));
    if (!cursor.success) return privateFailure(400);
    return privateJson(await getTaskInbox(request.headers, repositoryId, cursor.data));
  } catch {
    return privateFailure(503);
  }
}

export async function POST(request: Request, { params }: RepoParams) {
  try {
    const { repositoryId } = await params;
    const denied = denial(request, repositoryId, true);
    if (denied) return denied;
    if (new URL(request.url).search) return privateFailure(400);
    const body = await readVisualBody(request, 512);
    if (body instanceof Response) return body;
    const parsed = notificationCommandSchema.safeParse(body.data);
    if (!parsed.success) return privateFailure(400);
    const status = await changeTaskInbox(request.headers, repositoryId, parsed.data);
    return status === "ok" ? privateJson({ status }) : privateFailure(status === "conflict" ? 409 : 403);
  } catch {
    return privateFailure(503);
  }
}
