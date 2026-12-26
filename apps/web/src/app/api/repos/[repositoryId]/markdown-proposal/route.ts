import { editorHandler } from "../../../editor-response";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = editorHandler("proposal");
export const POST = editorHandler("review");
