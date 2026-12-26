import { getEvidenceImage } from "@nutshell/server/visual-history";
import { linkedOrigin, privateFailure, visualHeaders } from "../../../../visual-response";

export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ repositoryId: string; assetId: string }> }) {
  try {
    if (!linkedOrigin()) return privateFailure();
    const { repositoryId, assetId } = await params;
    const image = await getEvidenceImage(request.headers, repositoryId, assetId);
    if (!image) return privateFailure();
    return new Response(new Uint8Array(image.bytes), { headers: {
      ...visualHeaders, "Content-Type": image.mimeType, "Content-Security-Policy": "default-src 'none'; sandbox",
      "Content-Length": String(image.bytes.byteLength),
    } });
  } catch {
    return privateFailure(503);
  }
}
