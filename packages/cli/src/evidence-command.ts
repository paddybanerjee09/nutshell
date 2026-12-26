import { parseArgs } from "node:util";
import { agentCaptureSchema, repositoryEntitySchema } from "@nutshell/core/snapshot";
import { readAuthoringTree } from "./authoring-files.ts";
import { captureBrowser, checkRecipe } from "./evidence-browser.ts";
import { checkReference, imageDigest, imageType, listJobs, type LocalJob, readImage, readJob, writeJob } from "./evidence-cache.ts";
import { inspectSource, requireSource, sourceProblem } from "./evidence-source.ts";
import { endpoint, sendEvidence } from "./evidence-upload.ts";

const help = `Usage:
  nutshell evidence capture --ref NAME --repo-id ID --repo OWNER/REPO --entity ID
    --route /path --state STATE --viewport WIDTHxHEIGHT --environment NAME
    --target http://127.0.0.1:PORT [--ready CSS] [--mask CSS ...] [--exclude /path ...]
  nutshell evidence import --ref NAME --repo-id ID --repo OWNER/REPO --entity ID
    --route /scene/name --state STATE --viewport WIDTHxHEIGHT --environment NAME --file IMAGE
  nutshell evidence upload --ref NAME
  nutshell evidence retry --ref NAME
  nutshell evidence status [--ref NAME]

Add --preview to avoid capture, writes and network requests. Use --json for structured results.
Use a new local name for each capture. Only capture controlled data. The browser uses a clean
Firefox profile, UTC and a fixed clock. Imports require a private, sanitized PNG, JPEG or WebP.
Set NUTSHELL_ORIGIN and NUTSHELL_AGENT_TOKEN outside Git before uploading.
Attach uploaded references with change add --evidence NAME. Uploads are pending review.`;

function parse(args: readonly string[]) {
  const action = args[0];
  if (action !== "capture" && action !== "import" && action !== "upload" && action !== "retry" && action !== "status") {
    throw new Error("Expected evidence capture, import, upload, retry or status. See evidence --help.");
  }
  const string = { type: "string" } as const;
  const list = { ...string, multiple: true } as const;
  const bool = { type: "boolean" } as const;
  const { values, tokens } = parseArgs({
    args: args.slice(1), strict: true, tokens: true,
    options: {
      ref: string, "repo-id": string, repo: string, entity: string, state: string, environment: string,
      viewport: string, target: string, route: string, file: string, ready: string, mask: list, exclude: list,
      json: bool, preview: bool,
    },
  });
  const allowed = new Set(["json", "preview", "ref"]);
  if (action === "import" || action === "capture") {
    for (const key of ["repo-id", "repo", "entity", "route", "state", "viewport", "environment"]) allowed.add(key);
    for (const key of action === "import" ? ["file"] : ["target", "mask", "ready", "exclude"]) allowed.add(key);
  }
  for (const token of tokens) {
    if (token.kind !== "option" || !allowed.has(token.name)) throw new Error("Unexpected or repeated evidence option. See evidence --help.");
    if (token.name !== "mask" && token.name !== "exclude") allowed.delete(token.name);
  }
  return { action, values };
}

function status(cwd: string, ref?: string) {
  const source = inspectSource(cwd);
  return (ref ? [checkReference(ref)] : listJobs(cwd)).map(name => {
    try {
      const { job } = readJob(cwd, name);
      return { ref: name, status: sourceProblem(source, job.repository, job.capture) ?? job.status,
        upload: job.status, capture: job.capture, digest: job.digest, evidence: job.evidence };
    } catch {
      return { ref: name, status: "missing-or-damaged" };
    }
  });
}

async function execute(cwd: string, { action, values }: ReturnType<typeof parse>) {
  if (action === "status") return { jobs: status(cwd, values.ref) };
  const ref = checkReference(values.ref ?? "");
  const source = inspectSource(cwd);
  if (action === "upload" || action === "retry") {
    const { job, bytes } = readJob(cwd, ref);
    requireSource(source, job.repository, job.capture);
    if (job.evidence) return { ref, status: job.status, evidence: job.evidence, reused: true };
    if (values.preview) return { ref, endpoint: endpoint(job.repositoryId).href, capture: job.capture, bytes: bytes.length };
    try {
      const evidence = await sendEvidence(job, bytes);
      writeJob(cwd, { ...job, status: "uploaded", evidence });
      return { ref, status: "uploaded", evidence };
    } catch (error) {
      writeJob(cwd, { ...job, status: "failed" });
      throw error;
    }
  }

  const repositoryId = values["repo-id"] ?? "";
  if (!/^[1-9]\d{0,15}$/u.test(repositoryId) || !Number.isSafeInteger(Number(repositoryId))) {
    throw new Error("Supply the numeric GitHub repository ID with --repo-id.");
  }
  requireSource(source, values.repo ?? "");
  const dimensions = /^([1-9]\d{0,3})x([1-9]\d{0,3})$/u.exec(values.viewport ?? "");
  const checked = agentCaptureSchema.safeParse({
    entity_id: values.entity, source_revision: source.source_revision, source_digest: source.source_digest,
    route: values.route, state: values.state, environment: values.environment, captured_at: new Date().toISOString(),
    viewport: { width: Number(dimensions?.[1]), height: Number(dimensions?.[2]) }, method: action === "import" ? "import" : "browser",
  });
  if (!checked.success) throw new Error("Invalid " + checked.error.issues[0]?.path.join(".") + ". See evidence --help.");
  const capture = checked.data;
  const record = readAuthoringTree(cwd).get(".nutshell/entities/" + capture.entity_id + ".json");
  if (!record || repositoryEntitySchema.parse(JSON.parse(record)).id !== capture.entity_id) {
    throw new Error("Use a declared product entity ID for this capture.");
  }
  if (listJobs(cwd).includes(ref)) throw new Error("Reference already exists. Check evidence status or capture with a new reference.");
  const recipe = action === "capture" ? {
    target: values.target ?? "", ready: values.ready, masks: values.mask ?? [], excluded: values.exclude ?? [],
  } : undefined;
  if (recipe) checkRecipe(recipe, capture.route);
  else if (!values.file) throw new Error("Specify the image to import with --file.");
  const info = { ref, repositoryId, repository: source.repository, capture, recipe };
  if (values.preview) return { ...info, ...(recipe ? {} : { mimeType: imageType(readImage(cwd, values.file!)) }) };

  const bytes = recipe ? await captureBrowser(recipe, capture) : readImage(cwd, values.file!);
  requireSource(inspectSource(cwd), source.repository, capture);
  const job: LocalJob = { ...info, mimeType: imageType(bytes), status: "pending", digest: imageDigest(bytes) };
  writeJob(cwd, job, bytes);
  return { ref, status: job.status, capture, digest: job.digest, bytes: bytes.length };
}

export async function runEvidenceCommand(args: readonly string[], cwd: string) {
  if (args.length === 1 && args[0] === "--help") {
    console.log(help);
    return 0;
  }
  const json = args.includes("--json");
  try {
    const options = parse(args);
    const result = await execute(cwd, options);
    const output = { scope: "evidence", ok: true, action: options.action, preview: Boolean(options.values.preview), ...result };
    console.log(JSON.stringify(output, null, json ? undefined : 2));
    return 0;
  } catch (error) {
    const message = error instanceof Error && error.constructor === Error && !("code" in error)
      ? error.message : "Could not process evidence. Check evidence --help, Git state and local files.";
    if (json) console.log(JSON.stringify({ scope: "evidence", ok: false, message }));
    else console.error("nutshell: " + message);
    return 1;
  }
}
