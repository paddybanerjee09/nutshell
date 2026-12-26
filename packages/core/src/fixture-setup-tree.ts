import { z } from "zod";
import { parseFrontmatter } from "./frontmatter.ts";
import { projectRepositoryTree, repositoryEntitySchema, type RepositoryChange, type RepositoryProjection } from "./repo-snapshot.ts";
import { bootstrapRepositoryCoverage } from "./repository-change-validation.ts";
import { validateVault } from "./vault.ts";

const root = "nutshell-vault/";
const catalogPath = root + "_INDEX.md";
const taskPath = root + "CURRENT_TASK.md";
const contextPath = root + "features/nutshell-setup/CONTEXT.md";
const noteTemplatePath = root + "templates/NOTE.md";
const taskTemplatePath = root + "templates/TASK.md";
const configPath = ".nutshell/config.json";
const start = "<!-- nutshell:managed:start -->";
const finish = "<!-- nutshell:managed:end -->";
const markers = /<!--\s*nutshell\s*(?::\s*|[-\s]+)managed\b/giu;
const originalInstructions = [
  start,
  "## Nutshell repository memory",
  "",
  "After reading the applicable owner instructions, read [the vault index](nutshell-vault/_INDEX.md), then [the current task](nutshell-vault/CURRENT_TASK.md), then only relevant indexed notes.",
  "Keep one lead-owned current task. Use a feature branch and PR. Confirm the matching merge before resetting the task through guarded cleanup.",
  "Treat `nutshell-vault/archive/` as historical. Update affected notes and their catalog entries with the work.",
  finish,
];
// Keep released sections byte-for-byte so an edited owner file can never
// accidentally qualify for a managed upgrade.
const visualInstructions = [
  ...originalInstructions.slice(0, -1),
  "",
  "### Maintain the Product Map and visual history",
  "",
  "Use the installed Nutshell CLI from the repository root in an authorized coding session. Codex reads AGENTS.md. Point Claude Code or another agent here explicitly. These instructions and checks start no agent and grant no permissions.",
  "",
  "1. Run `nutshell context --query \"task description\" --budget 4000 --json` and inspect the affected source. On the first pass, map real features and screens in `.nutshell/entities/` with stable IDs, code paths, relationships, screen routes and indexed notes. Record uncertainties and gaps.",
  "2. Before editing, find an indexed baseline matching the source and visual state or record one in a separate reviewed change. Never invent earlier history. Plan the routes, states and viewports to repeat. Commit the tested implementation before capturing it.",
  "3. On clean source, verify the GitHub origin, repository ID and approved target. Use controlled data and mask sensitive fields. Run `nutshell evidence --help` for capture flags. Use `nutshell evidence capture` for a local web target or `nutshell evidence import` for a sanitized image. Give each state a fresh `--ref NAME`.",
  "4. With the approved NUTSHELL_ORIGIN and repository-scoped NUTSHELL_AGENT_TOKEN supplied privately in the environment, run `nutshell evidence upload --ref NAME`. Keep secrets out of arguments, prompts, logs, images and Git. Keep image files outside Git.",
  "5. Update relevant notes, decisions, links and mappings. Use `nutshell change add --help` to describe what changed, why and the user impact. Link entities and notes. Repeat `--evidence NAME` for uploaded states or use `--nonvisual \"reason\"` for a genuinely nonvisual change.",
  "6. Commit metadata separately in the same PR. Run `nutshell impact --base BASE --head HEAD --json` and `nutshell validate --base BASE --head HEAD --json` against the actual base. Report verification and access gaps. Check failures with `nutshell evidence status` and retry with `nutshell evidence retry --ref NAME`. Never substitute stale evidence or claim deployment from an upload.",
  finish,
];

export const firstMappingRequest = [
  "In this authorized coding session, read AGENTS.md and follow the repository’s instructions. Work from the checkout root. Verify the GitHub origin, repository ID and clean implementation at HEAD. Keep product code unchanged.",
  "",
  "1. Run `nutshell context --query \"initial product map\" --budget 4000 --json` and `nutshell map --json`. This read-only survey suggests candidates from tracked paths. Verify each against approved source, notes and indexed history. Report uncertain matches, missing access and unmapped areas.",
  "2. Map real features, screens or scenes, routes, relationships, code paths and indexed notes. Reuse existing entity IDs. Consult `nutshell entity add --help` to add reviewed mappings. Update relevant notes and their index entries.",
  "3. Use a matching indexed baseline only when source, route, state, viewport and environment agree. For missing baselines, use only approved states and controlled data. Follow `nutshell evidence --help` to capture a local target with `nutshell evidence capture` or import a sanitized image with `nutshell evidence import`. Mask sensitive fields, use a fresh `--ref NAME` per state and keep images outside Git.",
  "4. Only with an approved endpoint and repository-scoped credential supplied privately, run `nutshell evidence upload --ref NAME`. Keep secrets out of prompts, arguments, images, logs and Git. Check `nutshell evidence status` and report blocked or failed captures.",
  "5. Follow `nutshell change add --help` and repeat `--evidence NAME` for uploaded states. Prepare a separate metadata change for review. Run `nutshell impact --base BASE --head HEAD --json` and `nutshell validate --base BASE --head HEAD --json` against the actual commits. Report verified mappings and gaps. Uploads remain pending until merge and indexing. Never invent earlier history or claim deployment.",
].join("\n");

const managedInstructions = [
  ...visualInstructions.slice(0, -1),
  "",
  "### First mapping pass",
  "",
  "Use this request only when asked to map the current product.",
  "",
  ...firstMappingRequest.split("\n"),
  finish,
];

const setupDetails = z.strictObject({
  name: z.string().trim().min(1).max(160).regex(/^[^\p{Cc}]+$/u),
  description: z.string().trim().min(1).max(600).regex(/^[^\p{Cc}]+$/u),
  entityId: repositoryEntitySchema.shape.id,
});
const catalogMetadata = z.object({
  status: z.enum(["active", "planned", "accepted", "draft"]),
  tags: z.array(z.string()),
});

type SetupFile = { path: string; body: string };
type SetupDetails = z.input<typeof setupDetails>;
type SetupVariant = "fixture" | "github" | "local";

const setupCopy = {
  fixture: {
    tags: "setup, fixture",
    context: "This repository is a synthetic fixture for Nutshell's local setup flow.",
    consequences: "A simulated setup merge lets the local worker validate and publish this fixture's initial knowledge.",
    catalog: "The synthetic fixture setup context.",
    requirements: "This synthetic fixture exercises Nutshell's local repository setup.",
    rationale: "Give this synthetic fixture a versioned repository map and a shared vault.",
    technicalSummary: "Add the initial configuration, product entity and vault catalog through a setup proposal.",
  },
  github: {
    tags: "setup, repository",
    context: "This repository uses Nutshell for source-linked knowledge.",
    consequences: "After the setup pull request merges, Nutshell validates the default-branch revision before indexing it.",
    catalog: "The Nutshell repository setup context.",
    requirements: "Record this repository's product and implementation requirements here.",
    rationale: "Give this repository a versioned product map and a shared vault.",
    technicalSummary: "Add the initial configuration, product entity and vault catalog through a setup proposal.",
  },
  local: {
    tags: "setup, repository",
    context: "This repository uses Nutshell for source-linked knowledge.",
    consequences: "Update repository records and indexed notes as the project changes.",
    catalog: "The Nutshell repository setup context.",
    requirements: "Record this repository's product and implementation requirements here.",
    rationale: "Give this repository a versioned product map and a shared vault.",
    technicalSummary: "Add the initial configuration, product entity and vault catalog.",
  },
} as const;

type SetupCopy = (typeof setupCopy)[SetupVariant];

/** Only an exact previous block on its own lines is eligible for a reviewed upgrade. */
function replaceInstructions(owner: string, from: readonly string[], to: readonly string[]) {
  if (owner.match(markers)?.length !== 2) return null;
  for (const newline of ["\n", "\r\n"]) {
    const previous = from.join(newline);
    const offset = owner.indexOf(previous);
    if (offset < 0 || (offset > 0 && owner[offset - 1] !== "\n")) continue;
    const suffix = owner.slice(offset + previous.length);
    if (suffix && !/^\r?\n/u.test(suffix)) continue;
    const managed = to.join(newline);
    return { body: owner.slice(0, offset) + managed + suffix, managed };
  }
  return null;
}

export function upgradeManagedInstructions(owner: string) {
  return replaceInstructions(owner, originalInstructions, managedInstructions) ??
    replaceInstructions(owner, visualInstructions, managedInstructions);
}

/** Verify a prior version's already-open PR without authorizing an obsolete write. */
export function isPreviousManagedUpgrade(owner: string, proposed: string) {
  return replaceInstructions(owner, originalInstructions, visualInstructions)?.body === proposed;
}

function installInstructions(owner: string, variant: SetupVariant) {
  const instructions = variant === "fixture" ? originalInstructions : managedInstructions;
  const found = owner.match(markers);
  if (found) {
    const lines = owner.replaceAll("\r\n", "\n").split("\n");
    const first = lines.indexOf(start);
    const last = lines.indexOf(finish);
    if (found.length !== 2 || first < 0 || last <= first) {
      throw new Error("AGENTS.md has malformed or duplicate Nutshell markers. Resolve the managed section before retrying setup.");
    }
    const section = lines.slice(first, last + 1).join("\n");
    if (section !== instructions.join("\n") && section !== originalInstructions.join("\n") &&
        (variant === "fixture" || section !== visualInstructions.join("\n"))) {
      throw new Error("AGENTS.md already has a different Nutshell managed section. Review that section before retrying setup.");
    }
    return owner;
  }

  const newline = owner.includes("\r\n") ? "\r\n" : "\n";
  let separator = "";
  if (owner && !owner.endsWith(newline + newline)) {
    separator = owner.endsWith(newline) ? newline : newline + newline;
  }
  return owner + separator + instructions.join(newline) + newline;
}

type NoteSections = { context: string; decision: string; consequences: string; affectedFiles: string };

function memoryNote(date: string, id: string, tags: string, sections: NoteSections, extra = "") {
  return `---
id: ${id}
date: ${date}
status: active
tags: [${tags}]
${extra}---

## Context

${sections.context}

## Decision

${sections.decision}

## Consequences

${sections.consequences}

## Affected files

${sections.affectedFiles}
`;
}

function initialVault(copy: SetupCopy, date: string) {
  return new Map([
    [taskPath, memoryNote(date, "control-current-task", "control, task", {
      context: "No feature task is active.",
      decision: "The lead records the next feature here when work begins.",
      consequences: "Durable project guidance belongs in the indexed vault notes.",
      affectedFiles: "[Vault index](_INDEX.md)",
    }, `task_id: null
task_state: idle
task_revision: 0
repository_id: null
branch: null
base_branch: null
pr_number: null
pr_url: null
lead_agent: null
integration_checkout: null
last_verified_head: null
cleanup_pr_url: null
`)],
    [contextPath, memoryNote(date, "feature-nutshell-setup", copy.tags, {
      context: copy.context,
      decision: "Keep repository instructions and handoff files with the project. Register active Markdown in one vault index.",
      consequences: copy.consequences,
      affectedFiles: "[Index](../../_INDEX.md), [current task](../../CURRENT_TASK.md), and [.nutshell configuration](../../../.nutshell/config.json).",
    })],
    [noteTemplatePath, memoryNote(date, "template-note", "template, note", {
      context: "State why the note is needed. Give new notes a unique ID, an actual date, a lifecycle status, and relevant tags.",
      decision: "Record the concrete choice or current guidance.",
      consequences: "Record tradeoffs, verification, and follow-up. Archive superseded notes.",
      affectedFiles: "Name the affected paths and update [the index](../_INDEX.md).",
    })],
    [taskTemplatePath, memoryNote(date, "template-current-task", "template, task", {
      context: "Describe the single active feature, its scope, and its lead.",
      decision: "Reuse the fields of [the current task](../CURRENT_TASK.md). Advance its revision on each overwrite and record the actual branch and PR.",
      consequences: "Record progress, checks and blockers. Clear the task only after confirming the matching merge and guarded cleanup.",
      affectedFiles: "Link the relevant indexed notes and concrete source paths.",
    })],
  ]);
}

const catalogDescriptions = new Map([
  ["AGENTS.md", "Owner instructions and the Nutshell reading order."],
  ["README.md", "Repository handoff."],
  ["SPEC.md", "Repository requirements."],
  [catalogPath, "The sole active memory catalog."],
  [taskPath, "The single lead-owned task."],
  [noteTemplatePath, "Four-section format for durable notes."],
  [taskTemplatePath, "Guidance for overwriting and clearing the current task."],
]);

function makeCatalog(files: ReadonlyMap<string, string>, contextDescription: string, date: string) {
  const rows = ["| Path | Description | Status | Tags |", "| --- | --- | --- | --- |"];
  for (const path of [...files.keys(), catalogPath].sort()) {
    const vaultDocument = path.startsWith(root) && /\.md$/iu.test(path) && !path.startsWith(root + "archive/");
    if (!vaultDocument && !catalogDescriptions.has(path)) continue;
    let status = "active";
    let tags = vaultDocument ? "control, index" : "handoff";
    if (vaultDocument && path !== catalogPath) {
      const body = files.get(path)!;
      if (body.length > 256 * 1024) throw new Error(path + " exceeds the managed document size limit.");
      const parsed = parseFrontmatter(body);
      const metadata = catalogMetadata.safeParse(parsed.ok ? parsed.data : undefined);
      if (!metadata.success) throw new Error("Fix the active note metadata in " + path + " before generating the vault index.");
      status = metadata.data.status;
      tags = metadata.data.tags.filter((tag) => /^[a-z0-9_-]+$/iu.test(tag)).slice(0, 4).join(", ") || "memory";
    }
    if (!path.isWellFormed()) throw new Error("Use valid Unicode in tracked file names before retrying setup.");
    const relative = vaultDocument ? path.slice(root.length) : "../" + path;
    const destination = relative.split("/").map(encodeURIComponent).join("/");
    const description = path === contextPath ? contextDescription : catalogDescriptions.get(path) ?? "Repository note.";
    rows.push(`| [${path}](<${destination}>) | ${description} | ${status} | ${tags} |`);
  }
  return memoryNote(date, "control-vault-index", "control, index", {
    context: "Read this index before [the current task](CURRENT_TASK.md), then choose relevant notes.",
    decision: rows.join("\n"),
    consequences: "Keep one row per active managed Markdown file. Archive stays outside the active catalog.",
    affectedFiles: "The catalog above lists the managed files.",
  });
}

function addSetupRecords(files: Map<string, string>, details: SetupDetails, copy: SetupCopy, memoryPath: string) {
  const sourcePaths = [...files.keys()].some((path) => path.startsWith("src/")) ? ["src/**"] : [];
  const config: RepositoryProjection["config"] = {
    schema_version: 1,
    vault_root: "nutshell-vault",
    entity_kinds: [
      { slug: "feature", label: "Feature" },
      { slug: "screen", label: "Screen" },
      { slug: "service", label: "Service" },
      { slug: "module", label: "Module" },
    ],
    coverage: { include: [...bootstrapRepositoryCoverage.include], exclude: [...bootstrapRepositoryCoverage.exclude] },
  };
  const entity = repositoryEntitySchema.parse({
    schema_version: 1,
    id: details.entityId,
    kind: "module",
    title: details.name,
    summary: details.description,
    lifecycle: "active",
    code_paths: sourcePaths,
    memory_paths: [memoryPath],
    relations: [],
  });
  const change: RepositoryChange = {
    schema_version: 1,
    id: "chg_nutshell_setup",
    entity_ids: [entity.id],
    change_type: "added",
    summary: "Initialized Nutshell repository knowledge for " + details.name + ".",
    product_impact: "internal",
    rationale: copy.rationale,
    technical_summary: copy.technicalSummary,
    memory_paths: [memoryPath],
    evidence: [],
  };
  for (const [path, record] of [
    [configPath, config],
    [".nutshell/entities/" + entity.id + ".json", entity],
    [".nutshell/changes/" + change.id + ".json", change],
  ] as const) {
    const body = JSON.stringify(record, null, 2) + "\n";
    if (files.has(path) && files.get(path) !== body) {
      throw new Error("Setup conflicts with the existing " + path + " record. Review that record before retrying setup.");
    }
    files.set(path, body);
  }
}

export function buildRepositorySetupTree(
  files: readonly SetupFile[], info: SetupDetails, variant: SetupVariant, noteDate = "2026-11-26",
): SetupFile[] {
  const copy = setupCopy[variant];
  const details = setupDetails.safeParse(info);
  if (!details.success) throw new Error("Provide a valid repository name, description and stable entity ID before generating setup.");
  if (!z.iso.date().safeParse(noteDate).success) throw new Error("Provide a valid setup note date.");
  if (files.length > 5_000) throw new Error("The repository tree exceeds the path limit.");

  const tree = new Map<string, string>();
  for (const { path, body } of files) {
    if (tree.has(path)) throw new Error("The repository tree contains a duplicate path: " + path + ".");
    tree.set(path, body);
  }
  // Local initialization validates an existing configuration and its records in place.
  if (variant !== "local" || !tree.has(configPath)) {
    const existingVault = tree.has(catalogPath) && validateVault(tree).length === 0;
    if (existingVault && !tree.has("AGENTS.md")) {
      throw new Error("Add AGENTS.md and its catalog row before setup can install the managed section without changing your index.");
    }
    const owner = tree.get("AGENTS.md") ?? "";
    if (owner.length > 256 * 1024) throw new Error("AGENTS.md exceeds the managed document size limit.");
    tree.set("AGENTS.md", installInstructions(owner, variant));
    if (!existingVault) {
      if (!tree.has("README.md")) tree.set("README.md", "# Repository overview\n\nSee [the vault index](nutshell-vault/_INDEX.md) for shared repository knowledge.\n");
      if (!tree.has("SPEC.md")) tree.set("SPEC.md", "# Repository requirements\n\n" + copy.requirements + "\n");
      for (const [path, body] of initialVault(copy, noteDate)) {
        if (!tree.has(path)) tree.set(path, body);
      }
      if (!tree.has(catalogPath)) tree.set(catalogPath, makeCatalog(tree, copy.catalog, noteDate));
    }
    addSetupRecords(tree, details.data, copy, tree.has(contextPath) ? contextPath : catalogPath);
  }

  for (const path of tree.keys()) {
    for (let separator = path.lastIndexOf("/"); separator > 0; separator = path.lastIndexOf("/", separator - 1)) {
      const parent = path.slice(0, separator);
      if (tree.has(parent)) throw new Error("Setup cannot place " + path + " beneath the existing file " + parent + ".");
    }
  }
  const projection = projectRepositoryTree(tree);
  if (!projection.ok) {
    const issue = projection.issues[0]!;
    throw new Error("Setup cannot use " + issue.path + ". " + issue.message);
  }
  return [...tree.keys()].sort().map((path) => ({ path, body: tree.get(path)! }));
}

export function buildFixtureSetupTree(files: readonly SetupFile[], info: SetupDetails): SetupFile[] {
  return buildRepositorySetupTree(files, info, "fixture");
}
