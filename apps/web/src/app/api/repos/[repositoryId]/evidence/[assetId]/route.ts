import { getEvidenceImage } from "@nutshell/server/visual-history";
import { collaborationDenial, privateFailure, visualHeaders } from "../../../../visual-response";

export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ repositoryId: string; assetId: string }> }) {
  try {
    const { repositoryId, assetId } = await params;
    const denial = collaborationDenial(request, repositoryId);
    if (denial) return denial;
    const query = new URL(request.url).search;
    if (query && query !== "?size=thumbnail") return privateFailure();
    const image = await getEvidenceImage(request.headers, repositoryId, assetId, query ? "thumbnail" : "original");
    if (!image) return privateFailure();
    return new Response(new Uint8Array(image.bytes), { headers: {
      ...visualHeaders, "Content-Type": image.mimeType, "Content-Security-Policy": "default-src 'none'; sandbox",
      "Content-Length": String(image.bytes.byteLength),
    } });
  } catch {
    return privateFailure(503);
  }
}
