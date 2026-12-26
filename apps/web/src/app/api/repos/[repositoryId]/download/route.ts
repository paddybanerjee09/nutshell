import { personalDownload } from "../../../personal-download";
import type { RepoParams } from "../../../visual-response";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function POST(request: Request, context: RepoParams) {
  return personalDownload(request, context);
}
