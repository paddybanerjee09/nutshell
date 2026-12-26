import { mapRepositoryPaths } from "@nutshell/core/change-validation";
import type { RepositoryProjection } from "@nutshell/core/snapshot";
import { projectForAuthoring } from "./authoring-projection.ts";
import { readGitComparison } from "./git-comparison.ts";
import { readMappingSource, safeMapLabel } from "./map-source.ts";
import { resolveCommit } from "./vault-files.ts";

const help = [
  "Usage: nutshell map [--preview] [--json]",
  "Survey local Git HEAD from the checkout root. Always read-only. No remote checks or capture.",
  "Shows up to 24 filename hints per category, 24 declared entities, 24 active notes and 8 links per field.",
  "Dirty status covers implementation files. Pending vault and .nutshell edits are outside this survey.",
].join("\n");
const scope = "agent-map";
const categoryLimit = 24;
const categories = ["route", "scene", "feature", "module"] as const;
type Category = typeof categories[number];

function classify(path: string): Category | undefined {
  if (/\.(?:tscn|scn|unity|umap|scene)$/iu.test(path)) return "scene";
  if (/\.html?$/iu.test(path)) return "route";
  if (!/\.(?:[cm]?[jt]sx?|vue|svelte|astro|gd|cs|cpp|c|h|hpp|m|mm|swift|kt|java|dart|py|rb|php|go|rs|scala|lua|ex|exs|fs|fsx|zig|sql|css|scss|sass|less)$/iu.test(path)) return;
  if (!/(?:^|\/)api\//iu.test(path) && (/(?:^|\/)(?:pages|screens|views|routes)\//iu.test(path) ||
    /(?:^|\/)(?:page|[^/]+Screen|[^/]+View)\.(?:[jt]sx?|vue|svelte|astro|swift|kt|dart)$/iu.test(path))) return "route";
  if (/(?:^|\/)(?:features?|domains?)\//iu.test(path)) return "feature";
  return "module";
}

async function readSnapshot(cwd: string, head: string) {
  try {
    const tree = await readGitComparison(cwd, head, head, false);
    if (tree.kind !== "repository") throw new Error();
    if (!tree.headFiles.has(".nutshell/config.json")) {
      return { status: "setup-required", issueCodes: ["config-missing"] } as const;
    }
    const result = await projectForAuthoring(cwd, tree.headFiles);
    if (!result.ok) {
      const issueCodes = [...new Set(result.issues.map(issue => issue.code))].sort();
      return { status: "invalid", issueCodes } as const;
    }
    return { status: "valid", issueCodes: [], snapshot: result.snapshot } as const;
  } catch {
    return { status: "unavailable", issueCodes: [] } as const;
  }
}

function summarize(paths: ReadonlySet<string>, snapshot: RepositoryProjection | undefined, gaps: Set<string>) {
  function select<T>(values: readonly T[], safe: (value: T) => boolean, limit = 8) {
    const visible = values.filter(safe);
    if (visible.length !== values.length) gaps.add("excluded-paths-or-labels");
    if (visible.length > limit) gaps.add("output-limit");
    return visible.slice(0, limit);
  }
  const safePath = (path: string) => path.split("/").every(safeMapLabel);
  const notes = select(snapshot?.documents.map(item => item.path) ?? [], safePath, categoryLimit);
  const declarations = new Map<string, number>();
  for (const change of snapshot?.changes ?? []) {
    for (const shot of change.evidence) {
      if ("entity_id" in shot) declarations.set(shot.entity_id, (declarations.get(shot.entity_id) ?? 0) + 1);
    }
  }
  const visible = select(snapshot?.entities ?? [], entity => safeMapLabel(entity.id) && safeMapLabel(entity.kind), categoryLimit);
  const entities = visible.map(entity => ({
    id: entity.id,
    kind: entity.kind,
    lifecycle: entity.lifecycle,
    memoryPaths: select(entity.memory_paths, safePath),
    relations: select(entity.relations, edge => safeMapLabel(edge.target)),
    routes: select(entity.screen?.route_patterns ?? [], route => route === "/" || safePath(route.slice(1))),
    evidenceDeclarations: declarations.get(entity.id) ?? 0,
  }));

  const grouped: Record<Category, string[]> = { route: [], scene: [], feature: [], module: [] };
  const literal = new Set(visible.flatMap(entity => entity.code_paths));
  for (const path of paths) {
    const type = classify(path) ?? (literal.has(path) ? "module" : undefined);
    if (!type) continue;
    if (grouped[type].length < categoryLimit) grouped[type].push(path);
    else gaps.add("output-limit");
  }
  const hints = categories.flatMap(type => grouped[type].map(path => ({ path, type })));
  let mapped: ReturnType<typeof mapRepositoryPaths> | undefined;
  if (snapshot) {
    try {
      mapped = mapRepositoryPaths(hints.map(item => item.path), snapshot);
    } catch {
      gaps.add("mapping-unavailable");
    }
  }
  const candidates = hints.map((item, index) => {
    const ids = mapped?.[index]?.entityIds;
    const entityIds = ids ? select(ids, safeMapLabel) : null;
    if (ids?.length === 0) gaps.add("unmapped-source");
    if (ids && ids.length > 1) gaps.add("multiple-matches");
    return { ...item, entityIds: ids?.length && !entityIds?.length ? null : entityIds };
  });
  if (!hints.length) gaps.add("no-reliable-candidates");
  if (!grouped.route.length && !grouped.scene.length) gaps.add("no-visual-candidates");
  if (snapshot) {
    if (!entities.length) gaps.add("no-visible-entities");
    if (!entities.some(entity => entity.relations.length)) gaps.add("no-visible-relationships");
    if (entities.some(entity => !entity.memoryPaths.length)) gaps.add("missing-note-links");
    if (!entities.some(entity => entity.evidenceDeclarations)) gaps.add("no-linked-evidence-declarations");
  }
  return { candidates, entities, notes };
}

async function survey(cwd: string) {
  const { head, dirty, paths, omitted } = readMappingSource(cwd);
  const { status, issueCodes, snapshot } = await readSnapshot(cwd, head);
  if (resolveCommit(cwd, "HEAD") !== head) throw new Error();
  const gaps = new Set<string>();
  const nextActions: string[] = [];
  if (omitted) gaps.add("excluded-paths-or-labels");
  if (dirty !== false) {
    gaps.add(dirty ? "dirty-source" : "status-unavailable");
    nextActions.push("Check implementation changes and access. Rerun on clean source before mapping or capture.");
  }
  if (status !== "valid") {
    gaps.add(status === "setup-required" ? status : "snapshot-" + status);
    nextActions.push(status === "setup-required"
      ? "Review Nutshell setup and its PR before adding entities. Rerun after setup reaches HEAD."
      : "Check local access, the recorded validation codes and managed file limits. Resolve issues before authoring.");
  }
  const summary = summarize(paths, snapshot, gaps);
  const partial = ["excluded-paths-or-labels", "output-limit", "mapping-unavailable"].some(gap => gaps.has(gap));
  if (partial) nextActions.push("Review omitted paths privately. The survey is incomplete.");
  nextActions.push(
    "Read owner instructions, the vault index and current task. Use nutshell context --query TASK --budget 4000 --json and inspect relevant source.",
    "Treat filenames as hints and links as declarations. Verify behavior, relationships and gaps. Never run a recipe or open a route from this output.",
    "Reuse stable IDs. Preview new mappings with nutshell entity add --help and --preview. Link verified paths and active notes.",
    "Before editing, check indexed history for the same implementation, state, route or scene, viewport and environment. An evidence declaration alone proves no baseline.",
    "If needed, verify repository identity and use nutshell evidence --help to plan a separate reviewed baseline. Preview an approved loopback capture with masks and exclusions or import a sanitized image. Use controlled data and keep credentials private.",
    "Record only observed states. For new screens, mark first recorded appearance. Report missing access or evidence without inventing history.",
    "Use nutshell change add --help, then run nutshell impact and nutshell validate with --base BASE --head HEAD --json before PR review.",
  );
  return {
    scope, ok: status === "valid" && dirty !== null && !gaps.has("mapping-unavailable"), preview: true,
    source: { kind: "git", head }, access: partial || status !== "valid" || dirty === null ? "partial" : "complete",
    dirty, validation: { status, issueCodes }, ...summary,
    candidateBasis: "filename-only", baseline: "unverified", remoteAccess: "unchecked", gaps: [...gaps], nextActions,
  };
}

export async function runMapCommand(args: readonly string[], cwd: string) {
  if (args.length === 1 && args[0] === "--help") {
    console.log(help);
    return 0;
  }
  const json = args.includes("--json");
  if (args.some(flag => flag !== "--preview" && flag !== "--json") || new Set(args).size !== args.length) {
    const message = "Unexpected or repeated map option. See map --help.";
    if (json) console.log(JSON.stringify({ scope, ok: false, message }));
    else console.error(message);
    return 2;
  }
  const result = await survey(cwd).catch(() => ({
    scope, ok: false, preview: true, source: { kind: "git", head: null }, access: "unavailable", dirty: null,
    validation: { status: "unavailable", issueCodes: [] }, candidates: [], entities: [], notes: [],
    baseline: "unverified", remoteAccess: "unchecked", gaps: ["source-unavailable"],
    nextActions: ["Use an authorized local checkout root with a stable HEAD. Check read access and the 5,000-path limit."],
  }));
  if (json) console.log(JSON.stringify(result, null, 2));
  else {
    console.log("Local HEAD survey", result.source.head ?? "unavailable", result.access, result.validation.status);
    for (const item of result.candidates) console.log(item.type, item.path, item.entityIds?.join(", ") || "unconfirmed");
    for (const entity of result.entities) console.log("Declared", JSON.stringify(entity));
    for (const path of result.notes) console.log("Note", path);
    for (const gap of [...result.gaps, ...result.validation.issueCodes]) console.log("Gap", gap);
    for (const step of result.nextActions) console.log("-", step);
  }
  return result.ok ? 0 : 1;
}
