import { personalDownload } from "../../personal-download";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function POST(request: Request) {
  return personalDownload(request);
}
