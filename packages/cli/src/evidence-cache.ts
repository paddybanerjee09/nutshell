import { createHash, randomUUID } from "node:crypto";
import { closeSync, constants, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readSync, readdirSync,
  realpathSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { agentCaptureSchema, agentEvidenceSchema, type AgentCapture, type AgentEvidence } from "@nutshell/core/snapshot";
import type { BrowserRecipe } from "./evidence-browser.ts";
import { evidenceDirectory, inspectSource, requireSource } from "./evidence-source.ts";

const limit = 8 * 1024 * 1024;
const reference = /^[a-z0-9][a-z0-9_-]{0,63}$/u;
const prefix = "capture-";

export type LocalJob = {
  ref: string;
  repositoryId: string;
  repository: string;
  capture: AgentCapture;
  mimeType: string;
  digest: string;
  recipe?: BrowserRecipe;
  status: "pending" | "failed" | "uploaded";
  evidence?: AgentEvidence;
};

export function checkReference(ref: string) {
  if (!reference.test(ref)) throw new Error("Use a short lower-case --ref with letters, digits, underscores or hyphens.");
  return ref;
}

function privateDirectory(path: string, create = false) {
  if (create && !existsSync(path)) mkdirSync(path, { mode: 0o700 });
  if (!lstatSync(path).isDirectory() || realpathSync(path) !== path) throw new Error("Unsafe evidence cache directory.");
  return path;
}

export function listJobs(cwd: string) {
  const directory = evidenceDirectory(cwd);
  if (!existsSync(directory)) return [];
  return readdirSync(privateDirectory(directory)).filter(name => name.startsWith(prefix)).map(name => name.slice(prefix.length));
}

function jobPath(cwd: string, ref: string, create = false) {
  const directory = privateDirectory(evidenceDirectory(cwd), create);
  const path = join(directory, prefix + checkReference(ref));
  if (create) {
    if (existsSync(path)) throw new Error("Reference already used. Review evidence status, retry the upload or choose a new --ref.");
    mkdirSync(path, { mode: 0o700 });
  }
  return privateDirectory(path);
}

// Reject links, pipes and oversized reads before touching image bytes. The
// database service remains responsible for decoding and stripping metadata.
function boundedFile(path: string, max: number) {
  const expected = lstatSync(path, { bigint: true });
  if (!expected.isFile() || expected.nlink !== 1n || expected.size > max || !expected.size || realpathSync(path) !== path) {
    throw new Error("Expected a regular file within the size limit.");
  }
  const handle = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const stat = fstatSync(handle, { bigint: true });
    if (stat.ino !== expected.ino || stat.dev !== expected.dev || stat.size !== expected.size) throw new Error("File changed.");
    const bytes = Buffer.alloc(Number(expected.size));
    for (let offset = 0; offset < bytes.length;) {
      const count = readSync(handle, bytes, offset, bytes.length - offset, offset);
      if (!count) throw new Error("Short read.");
      offset += count;
    }
    const final = fstatSync(handle, { bigint: true });
    if (final.size !== expected.size || final.mtimeNs !== expected.mtimeNs) throw new Error("File changed during read.");
    return bytes;
  } finally {
    closeSync(handle);
  }
}

export function readImage(cwd: string, file: string) {
  try {
    return boundedFile(resolve(cwd, file), limit);
  } catch {
    throw new Error("Provide a single private image file up to 8 MiB without symlinks.");
  }
}

export function imageType(bytes: Buffer) {
  if (bytes.length <= limit) {
    if (bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))) return "image/png";
    if (bytes.subarray(0, 3).equals(Buffer.from("ffd8ff", "hex"))) return "image/jpeg";
    if (bytes.toString("latin1", 0, 4) === "RIFF" && bytes.toString("latin1", 8, 12) === "WEBP") return "image/webp";
  }
  throw new Error("Only PNG, JPEG and WebP images up to 8 MiB are supported.");
}

export function imageDigest(bytes: Buffer) {
  return createHash("sha256").update(bytes).digest("hex");
}

export function writeJob(cwd: string, job: LocalJob, bytes?: Buffer) {
  const path = jobPath(cwd, job.ref, Boolean(bytes));
  const privateOptions = { mode: 0o600, flag: "wx" };
  if (bytes) writeFileSync(join(path, "image"), bytes, privateOptions);
  const temporary = join(path, randomUUID());
  writeFileSync(temporary, JSON.stringify(job), privateOptions);
  renameSync(temporary, join(path, "record.json"));
}

export function matchEvidence(capture: AgentCapture, value: unknown) {
  const parsed = agentEvidenceSchema.safeParse(value);
  if (parsed.success) {
    const returned = Object.fromEntries(Object.keys(capture).map(key => [key, parsed.data[key as keyof AgentCapture]]));
    if (isDeepStrictEqual(capture, returned)) return parsed.data;
  }
  throw new Error("Upload response did not match the original capture. Retry with the same reference.");
}

export function readJob(cwd: string, ref: string) {
  checkReference(ref);
  try {
    const path = jobPath(cwd, ref);
    const job: LocalJob = JSON.parse(boundedFile(join(path, "record.json"), 65_536).toString("utf8"));
    const capture = agentCaptureSchema.parse(job.capture);
    const bytes = boundedFile(join(path, "image"), limit);
    if (job.ref !== ref || typeof job.repository !== "string" || typeof job.repositoryId !== "string" ||
        !/^[1-9]\d{0,15}$/u.test(job.repositoryId) || !Number.isSafeInteger(Number(job.repositoryId)) ||
        job.digest !== imageDigest(bytes) || job.mimeType !== imageType(bytes) ||
        !["pending", "failed", "uploaded"].includes(job.status)) throw new Error();
    const evidence = job.status === "uploaded" ? matchEvidence(capture, job.evidence) : undefined;
    return { job: { ...job, capture, evidence }, bytes };
  } catch {
    throw new Error("Missing or invalid private evidence job. Check evidence status or capture with a new reference.");
  }
}

export function attachedEvidence(cwd: string, refs: string[]) {
  if (!refs.length) return [];
  if (refs.length > 16 || new Set(refs).size !== refs.length) throw new Error("Provide up to 16 distinct evidence references.");
  const current = inspectSource(cwd);
  const ids = new Set<string>();
  return refs.map(ref => {
    const { job } = readJob(cwd, ref);
    if (!job.evidence) throw new Error("Upload each evidence reference before attaching it. Use evidence retry for failed uploads.");
    requireSource(current, job.repository, job.capture);
    ids.add(job.repositoryId);
    if (ids.size > 1) throw new Error("All evidence must belong to one repository.");
    return job.evidence;
  });
}
