import { request } from "node:https";
import { getCACertificates } from "node:tls";
import type { AgentEvidence } from "@nutshell/core/snapshot";
import { loopbackOrigin } from "./evidence-browser.ts";
import { type LocalJob, matchEvidence } from "./evidence-cache.ts";

export function endpoint(repositoryId: string) {
  const origin = loopbackOrigin(process.env.NUTSHELL_ORIGIN ?? "", true);
  return new URL(origin + "/api/repos/" + repositoryId + "/evidence");
}

// No automatic redirects, proxies, cookies, or persisted credentials. Do not
// include provider response bodies or network error details in CLI diagnostics.
export async function sendEvidence(job: LocalJob, bytes: Buffer): Promise<AgentEvidence> {
  const url = endpoint(job.repositoryId);
  const token = process.env.NUTSHELL_AGENT_TOKEN;
  if (!token || !/^nsa_[A-Za-z0-9_-]{43}$/u.test(token)) throw new Error("Set NUTSHELL_AGENT_TOKEN to a current credential for this repository.");
  const body = JSON.stringify({ repository: job.repository, capture: job.capture, mimeType: job.mimeType, content: bytes.toString("base64") });
  const response = await new Promise<{ status: number; data: Buffer }>((resolve, reject) => {
    const req = request(url, {
      method: "POST", agent: false, rejectUnauthorized: true, signal: AbortSignal.timeout(30_000),
      ca: [...getCACertificates("default"), ...getCACertificates("system")],
      headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body), Authorization: "Bearer " + token },
    }, res => {
      const chunks: Buffer[] = [];
      let length = 0;
      res.on("error", reject);
      res.on("data", (chunk: Buffer) => {
        length += chunk.length;
        if (length > 16_384) res.destroy(new Error("Response too large."));
        else chunks.push(chunk);
      });
      res.on("end", () => resolve({ status: res.statusCode ?? 0, data: Buffer.concat(chunks) }));
    });
    req.on("error", reject);
    req.end(body);
  }).catch(() => { throw new Error("Could not reach the HTTPS evidence service. Check the local certificate and retry the same reference."); });
  if (response.status !== 200) throw new Error("Upload refused (HTTP " + response.status + "). Check the credential, repository and image, then retry.");
  let value;
  try {
    value = JSON.parse(response.data.toString("utf8"));
  } catch {
    throw new Error("Expected a JSON evidence receipt. Check the local origin and retry.");
  }
  return matchEvidence(job.capture, value?.status === "ready" ? value.evidence : undefined);
}
