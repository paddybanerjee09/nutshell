import { editorHandler } from "../../../editor-response";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = editorHandler("draft");
export const POST = editorHandler("create");
export const PATCH = editorHandler("save");
