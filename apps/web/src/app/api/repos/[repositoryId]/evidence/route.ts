import { uploadEvidence } from "@nutshell/server/visual-history";
import { linkedOrigin, privateFailure, privateJson, readVisualBody, type RepoParams } from "../../../visual-response";

export const dynamic = "force-dynamic";
let inFlight = 0;

export async function POST(request: Request, { params }: RepoParams) {
  try {
    if (!linkedOrigin()) return privateFailure();
    const match = /^Bearer (nsa_[A-Za-z0-9_-]{43})$/u.exec(request.headers.get("authorization") ?? "");
    if (!match || request.headers.has("origin") || request.headers.has("cookie")) return privateFailure(403);
    if (inFlight >= 3) return privateFailure(429);
    inFlight++;
    try {
      // 8 MiB encoded as base64, plus bounded metadata.
      const body = await readVisualBody(request, 11_184_812 + 8192);
      if (body instanceof Response) return body;
      const evidence = await uploadEvidence((await params).repositoryId, match[1]!, body.data);
      return evidence ? privateJson({ status: "ready", evidence }) : privateFailure(403);
    } finally {
      inFlight--;
    }
  } catch {
    return privateFailure(503);
  }
}
