import { changeEditor, readEditor } from "@nutshell/server/connected-editor";
import { collaborationDenial, privateFailure, readVisualBody, visualHeaders, type RepoParams } from "./visual-response";

type Result = Awaited<ReturnType<typeof changeEditor | typeof readEditor>>;
function respond(value: Result) {
  if (!value || value.status === "forbidden") return privateFailure();
  if (value.status === "unavailable") return privateFailure(503);
  const status = value.status === "conflict" ? 409 : value.status === "invalid_candidate" ? 422 : value.status === "invalid" ? 400 : 200;
  return Response.json(value, { status, headers: { ...visualHeaders, "X-Nutshell-Provider": "github" } });
}

export function editorHandler(action: "draft" | "proposal" | "review" | "create" | "save") {
  return async (request: Request, { params }: RepoParams) => {
    try {
      const { repositoryId } = await params;
      const read = action === "draft" || action === "proposal";
      const denied = collaborationDenial(request, repositoryId, !read);
      if (denied) return denied;
      if (!/^[A-Za-z0-9_-]{43}$/u.test(request.headers.get("x-nutshell-session") ?? "")) return privateFailure();
      const query = new URL(request.url).searchParams;
      if (read) {
        if (query.size > 1 || (query.size === 1 && !query.has("path"))) return privateFailure(400);
        return respond(await readEditor(request.headers, repositoryId, action === "proposal", query.get("path") ?? undefined));
      }
      if (query.size) return privateFailure(400);
      const body = await readVisualBody(request, action === "save" ? 6 * (256 * 1024 + 512) + 512 : 8192);
      if (body instanceof Response) return body;
      return respond(await changeEditor(request.headers, repositoryId, action, body.data));
    } catch {
      return privateFailure(503);
    }
  };
}
