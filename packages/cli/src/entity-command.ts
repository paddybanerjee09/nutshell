import { parseArgs } from "node:util";
import { projectRepositoryTree, repositoryEntitySchema, type RepositorySnapshotIssue } from "@nutshell/core/snapshot";
import { applyAuthoringEdits, readAuthoringTree } from "./authoring-files.ts";
import { projectForAuthoring } from "./authoring-projection.ts";
import { readMappingSource } from "./map-source.ts";
import { resolveCommit } from "./vault-files.ts";

const help = `Usage:
  nutshell entity add --id <stable-id> --kind <configured-kind> --title <title>
    --summary <description> --code <tracked-path> --memory <active-vault-note>
    [--relation <type>:<target-id>] [--route /calendar] [--preview] [--json]

Map an observed feature, screen, service or module after reading its source.
Repeat --code, --memory, --relation and --route as needed. Use literal tracked
files at a clean HEAD. Only screens may have routes. Link existing entities
with part_of, depends_on, implemented_by or appears_on. Creates one active
entity for review. Never edits existing records or writes history.`;

function parse(args: readonly string[]) {
  const string = { type: "string" } as const;
  const list = { ...string, multiple: true } as const;
  const flag = { type: "boolean" } as const;
  const { values, tokens } = parseArgs({
    args: [...args], tokens: true, strict: true, allowPositionals: false,
    options: { id: string, kind: string, title: string, summary: string, code: list, memory: list,
      relation: list, route: list, preview: flag, json: flag },
  });
  const seen = new Set<string>();
  for (const token of tokens) {
    if (token.kind !== "option") throw new Error();
    const key = JSON.stringify([token.name, token.value]);
    if (seen.has(key) || (!Array.isArray(values[token.name as keyof typeof values]) && seen.has(token.name))) throw new Error();
    seen.add(key);
    seen.add(token.name);
  }
  if (!values.code?.length || !values.memory?.length) throw new Error();
  const entity = repositoryEntitySchema.parse({
    schema_version: 1, id: values.id, kind: values.kind, title: values.title, summary: values.summary, lifecycle: "active",
    code_paths: values.code, memory_paths: values.memory,
    relations: (values.relation ?? []).map(value => {
      const pair = value.split(":");
      if (pair.length !== 2 || pair[1] === values.id) throw new Error();
      return { type: pair[0], target: pair[1] };
    }),
    ...(values.route && { screen: { route_patterns: values.route } }),
  });
  return { entity, preview: Boolean(values.preview) };
}

export async function runEntityCommand(args: readonly string[], cwd: string) {
  if (args.at(-1) === "--help" && (args.length === 1 || (args.length === 2 && args[0] === "add"))) {
    console.log(help);
    return 0;
  }
  const json = args.includes("--json");
  const scope = "entity-authoring";
  function fail(message: string, issues?: readonly RepositorySnapshotIssue[]) {
    if (json) console.log(JSON.stringify({ scope, ok: false, message, issues }));
    else {
      console.error(message);
      for (const issue of issues ?? []) console.error(JSON.stringify(issue.path) + " [" + issue.code + "] " + issue.message);
    }
    return 1;
  }
  let options;
  try {
    if (args[0] !== "add") throw new Error();
    options = parse(args.slice(1));
  } catch {
    return fail("Use unique options, a stable ID, a title, a kind, a description, code and memory. See entity add --help.");
  }
  const { entity, preview } = options;
  const path = ".nutshell/entities/" + entity.id + ".json";
  try {
    const source = readMappingSource(cwd);
    if (source.dirty !== false) return fail("Commit source changes before mapping. Check Git access if status is unavailable.");
    if (entity.code_paths.some(code => !source.paths.has(code))) {
      return fail("Use exact eligible files from Git HEAD. Review the paths with nutshell map --json.");
    }
    const files = readAuthoringTree(cwd);
    const base = await projectForAuthoring(cwd, files);
    if (!base.ok) return fail("Check the existing vault and product records before mapping.", base.issues);
    const prior = base.snapshot.entities.find(item => item.id.toLowerCase() === entity.id.toLowerCase());
    if (prior && JSON.stringify(prior) !== JSON.stringify(entity)) {
      return fail("This ID is already in use. Review the existing entity instead of replacing it.");
    }
    const body = JSON.stringify(entity, null, 2) + "\n";
    files.set(path, body);
    const acceptedChanges = new Map(base.snapshot.changes.map(item => [item.id, item]));
    const next = projectRepositoryTree(files, { acceptedChanges });
    if (!next.ok) return fail("Check the entity, relationship targets and active notes.", next.issues);
    if (resolveCommit(cwd, "HEAD") !== source.head) return fail("HEAD moved. Rerun nutshell map before adding an entity.");
    if (!preview && !prior) applyAuthoringEdits(cwd, [{ path, body }]);
    const status = prior ? "unchanged" : preview ? "preview" : "created";
    if (json) console.log(JSON.stringify({ scope, ok: true, status, preview, path, entity, head: source.head }, null, 2));
    else console.log((prior ? "Already mapped " : preview ? "Would create " : "Created ") + path + (preview ? "\n" + body : ""));
    return 0;
  } catch {
    return fail("Could not verify or create the mapping. Check checkout access, setup, file limits and concurrent edits.");
  }
}
