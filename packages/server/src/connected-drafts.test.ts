import { randomBytes, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import type { EditorAction } from "@nutshell/core/connected-editor";
import { buildRepositorySetupTree } from "@nutshell/core/fixture-setup-tree";
import { projectRepositoryTree } from "@nutshell/core/snapshot";
import { and, eq } from "drizzle-orm";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { requireLocalDatabaseUrl } from "./config.ts";
import {
  createConnectedDraft, listConnectedDrafts, prepareConnectedDraft, readConnectedDraft, saveConnectedDraft,
  type ConnectedDraftScope,
} from "./connected-drafts.ts";
import { observeProposal, reviewProposal } from "./connected-proposals.ts";
import { draftSourceBlob } from "./draft-content.ts";
import type { EditorScope } from "./runtime.ts";
import {
  githubAcceptedChange, githubIndexState, githubMarkdownDraft, githubRepositoryAssociation, githubSnapshot,
  installation, repository, user,
} from "./schema.ts";

const path = "nutshell-vault/features/nutshell-setup/CONTEXT.md";
const fresh = "nutshell-vault/features/planner/Planning notes.md";
const catalog = "nutshell-vault/_INDEX.md";
const sourceRevision = randomBytes(20).toString("hex");
const files = buildRepositorySetupTree([], { name: "Planner", description: "Calendar", entityId: "ent_planner" }, "github");
const tree = { paths: files.map(file => file.path), files };
const source = files.find(file => file.path === path)!.body;
const base = { path, sourceRevision, version: 0, markdown: source + "\nNew text.\n" };
const create = { path: fresh, sourceRevision, title: "Planning notes" };

it("requires both contributor authority and GitHub write access before touching draft storage", async () => {
  for (const role of ["owner", "manager", "member", "viewer"] as const) {
    const scope = { role, canWrite: role === "viewer", connectionEpoch: 1 } as ConnectedDraftScope;
    const denied = { status: "forbidden" };
    expect(await listConnectedDrafts(scope)).toEqual(denied);
    expect(await readConnectedDraft(scope, path)).toEqual(denied);
    expect(await createConnectedDraft(scope, create, tree.paths)).toEqual(denied);
    expect(await saveConnectedDraft(scope, base)).toEqual(denied);
    expect(await prepareConnectedDraft(scope, { ...base, version: 1 }, tree)).toEqual(denied);
  }
});

it("refuses unsafe and reserved paths, invalid UTF-8 text, oversized changes and injected authors", async () => {
  const scope = { role: "member", canWrite: true, connectionEpoch: 1 } as ConnectedDraftScope;
  for (const suffix of ["../outside.md", "_INDEX.md", "CURRENT_TASK.md", "templates/template.md", "decisions/design.md",
    "workflows/flow.md", "policies/writes.md", "AGENTS.md", "archive/old.md", ".git/file.md", "wild*.md", "notes\\test.md"]) {
    const bad = "nutshell-vault/" + suffix;
    expect(await readConnectedDraft(scope, bad)).toEqual({ status: "invalid" });
    expect(await saveConnectedDraft(scope, { ...base, path: bad })).toEqual({ status: "invalid" });
    expect(await createConnectedDraft(scope, { ...create, path: bad }, tree.paths)).toEqual({ status: "invalid" });
  }
  for (const markdown of ["\0", "\uD800", "雪".repeat(90_000)]) {
    expect(await saveConnectedDraft(scope, { ...base, markdown })).toEqual({ status: "invalid" });
  }
  const injected = { ...base, userId: randomUUID() };
  expect(await saveConnectedDraft(scope, injected)).toEqual({ status: "invalid" });
});

describe.skipIf(process.env.NUTSHELL_VERIFY !== "1")("connected Markdown in PostgreSQL", () => {
  const schema = "connected_drafts_test_" + randomBytes(12).toString("hex");
  const writer = randomUUID();
  const other = randomUUID();
  let nextId = 100;
  let db: NodePgDatabase;
  let pool: pg.Pool;
  let created = false;
  type Scope = Omit<ConnectedDraftScope, "tx">;

  beforeAll(async () => {
    const connectionString = requireLocalDatabaseUrl(process.env.TEST_DATABASE_URL, "Verification database", "nutshell_alpha_test");
    pool = new pg.Pool({ connectionString, options: "-c search_path=" + schema, connectionTimeoutMillis: 10_000 });
    await pool.query("CREATE SCHEMA " + schema);
    created = true;
    db = drizzle(pool);
    const migrations = readMigrationFiles({ migrationsFolder: fileURLToPath(new URL("../migrations", import.meta.url)) });
    for (const migration of migrations) await pool.query(migration.sql.join("\n"));
    await db.insert(user).values([writer, other].map(id => ({ id, name: "Writer", email: id + "@example.test" })));
  }, 30_000);

  afterAll(async () => {
    try {
      if (created) await pool.query("DROP SCHEMA " + schema + " CASCADE");
    } finally {
      await pool?.end();
    }
  });

  async function publish(scope: Scope, contents = files) {
    const projection = projectRepositoryTree(new Map(contents.map(file => [file.path, file.body])));
    if (!projection.ok) throw new Error("Invalid test tree.");
    const key = { repositoryId: scope.repositoryId, connectionEpoch: scope.connectionEpoch };
    const revision = scope.headRevision;
    await db.insert(githubSnapshot).values({ ...key, revision, schemaVersion: 1, policyVersion: 1, projection: projection.snapshot });
    const pointer = { status: "current" as const, headRevision: revision, indexedRevision: revision,
      indexedSchemaVersion: 1, indexedPolicyVersion: 1 };
    await db.insert(githubIndexState).values({ ...key, ...pointer }).onConflictDoUpdate({
      target: [githubIndexState.repositoryId, githubIndexState.connectionEpoch], set: pointer,
    });
    return projection.snapshot;
  }

  async function connect(): Promise<Scope> {
    const id = ++nextId;
    await db.insert(installation).values({ id });
    await db.insert(repository).values({ id, installationId: id, name: "test/calendar", description: "" });
    await db.insert(githubRepositoryAssociation).values({ repositoryId: id, repositoryNodeId: randomUUID(), ownerId: 12 });
    const scope = { repositoryId: id, connectionEpoch: 1, role: "member" as const, canWrite: true,
      userId: writer, headRevision: sourceRevision };
    await publish(scope);
    return scope;
  }

  function run<Result>(scope: Scope, action: (scope: ConnectedDraftScope) => Promise<Result>) {
    return db.transaction(tx => action({ ...scope, tx }));
  }

  it("preserves literal text and keeps existing edits and new notes private to author, epoch and repository", async () => {
    const scope = await connect();
    const markdown = "Mixed\r\nline\rendings\n雪";
    expect(await run(scope, s => saveConnectedDraft(s, { ...base, markdown }))).toMatchObject({
      status: "saved", draft: { version: 1, path, sourceBlob: draftSourceBlob(source), markdown },
    });
    expect(await run(scope, s => createConnectedDraft(s, create, tree.paths))).toMatchObject({
      status: "saved", draft: { path: fresh, version: 1, sourceBlob: null, markdown: expect.stringContaining("# Planning notes") },
    });
    expect(await run(scope, listConnectedDrafts)).toEqual({ status: "ready", drafts: [{ path: fresh }] });
    expect(await run(scope, s => readConnectedDraft(s, path))).toMatchObject({ status: "ready", source, draft: { markdown } });
    const renewed = { ...scope, connectionEpoch: 2 };
    await publish(renewed);
    for (const otherScope of [{ ...scope, userId: other }, renewed, await connect()]) {
      expect(await run(otherScope, s => readConnectedDraft(s, path))).toMatchObject({ status: "ready", source, draft: null });
      expect(await run(otherScope, s => readConnectedDraft(s, fresh))).toEqual({ status: "unavailable" });
      expect(await run(otherScope, listConnectedDrafts)).toEqual({ status: "ready", drafts: [] });
    }
  });

  it("serializes competing initial and subsequent saves and pins the exact draft through preview", async () => {
    const scope = await connect();
    for (const version of [0, 1]) {
      const responses = await Promise.all(["First", "Second"].map(text =>
        run(scope, s => saveConnectedDraft(s, { ...base, version, markdown: source + "\n" + text + "\n" }))));
      expect(responses.map(row => row.status).sort()).toEqual(["conflict", "saved"]);
      const saved = responses.find(row => row.status === "saved");
      expect(responses.find(row => row.status === "conflict")).toMatchObject({
        reason: "version", source, currentRevision: sourceRevision, draft: saved!.draft,
      });
    }
    const target = { path, sourceRevision, version: 2 };
    expect(await run(scope, s => prepareConnectedDraft(s, { ...target, version: 1 }, tree)))
      .toMatchObject({ status: "conflict", reason: "version" });
    await run(scope, async s => {
      const result = await prepareConnectedDraft(s, target, tree);
      if (result.status !== "prepared") throw new Error("Missing validated preview.");
      expect(result.files).toEqual([{ path, before: source, after: result.draft.markdown }]);
      await expect(db.transaction(tx => tx.select().from(githubMarkdownDraft)
        .where(and(eq(githubMarkdownDraft.repositoryId, scope.repositoryId), eq(githubMarkdownDraft.path, path)))
        .for("update", { noWait: true }))).rejects.toThrow();
    });
  });

  it("requires current indexing and explicit reconciliation against the exact latest version and source", async () => {
    const original = await connect();
    await run(original, s => saveConnectedDraft(s, base));
    const current = { ...original, headRevision: randomBytes(32).toString("hex") };
    const update = { ...base, sourceRevision: current.headRevision, version: 1, rebase: true as const };
    expect(await run(current, s => saveConnectedDraft(s, update))).toMatchObject({
      status: "conflict", reason: "source", indexed: false, currentRevision: current.headRevision, source: null, draft: { markdown: base.markdown },
    });
    const latest = source + "\nNew upstream content.\n";
    const nextFiles = files.map(file => file.path === path ? { path, body: latest } : file);
    await publish(current, nextFiles);
    expect(await run(current, s => readConnectedDraft(s, path))).toMatchObject({
      status: "conflict", reason: "source", source: latest, draft: { sourceRevision, version: 1 },
    });
    expect(await run(current, s => saveConnectedDraft(s, { ...update, rebase: undefined }))).toMatchObject({ status: "conflict" });
    expect(await run(current, s => saveConnectedDraft(s, { ...update, version: 2 }))).toMatchObject({ reason: "version", indexed: true });
    expect(await run(current, s => saveConnectedDraft(s, update))).toMatchObject({
      status: "saved", draft: { version: 2, sourceRevision: current.headRevision, sourceBlob: draftSourceBlob(latest) },
    });
    const target = { ...update, version: 2 };
    expect(await run(current, s => prepareConnectedDraft(s, target, tree))).toMatchObject({ status: "conflict", reason: "source" });
    expect(await run(current, s => prepareConnectedDraft(s, target, { ...tree, files: nextFiles }))).toMatchObject({ status: "prepared" });
  });

  it("allows a first save to reconcile only against an existing note at the current indexed revision", async () => {
    const current = { ...await connect(), headRevision: randomBytes(20).toString("hex") };
    const input = { ...base, sourceRevision: current.headRevision, rebase: true as const };
    expect(await run(current, s => saveConnectedDraft(s, input))).toMatchObject({
      status: "conflict", indexed: false, source: null, draft: null,
    });
    const latest = source + "\nUpstream text.\n";
    await publish(current, files.map(file => file.path === path ? { path, body: latest } : file));
    expect(await run(current, s => saveConnectedDraft(s, base))).toMatchObject({
      status: "conflict", reason: "source", indexed: true, source: latest, draft: null,
    });
    expect(await run(current, s => saveConnectedDraft(s, { ...input, path: fresh }, tree.paths))).toMatchObject({
      status: "conflict", indexed: true, source: null, draft: null,
    });
    expect(await run(current, s => saveConnectedDraft(s, input))).toMatchObject({
      status: "saved", draft: { version: 1, sourceRevision: current.headRevision, sourceBlob: draftSourceBlob(latest) },
    });
  });

  it("rejects file and directory collisions, rebases absent notes and adds exactly one validated catalog row", async () => {
    const scope = await connect();
    for (const collision of [fresh.toUpperCase(), fresh + "/child", "nutshell-vault/features/planner"]) {
      expect(await run(scope, s => createConnectedDraft(s, create, [...tree.paths, collision]))).toMatchObject({ status: "conflict" });
    }
    const saved = await run(scope, s => createConnectedDraft(s, create, tree.paths));
    if (saved.status !== "saved") throw new Error("Expected a saved new note.");
    const current = { ...scope, headRevision: randomBytes(20).toString("hex") };
    await publish(current);
    const update = { path: fresh, sourceRevision: current.headRevision, markdown: saved.draft.markdown, version: 1, rebase: true as const };
    expect(await run(current, s => saveConnectedDraft(s, update))).toMatchObject({ status: "conflict" });
    expect(await run(current, s => saveConnectedDraft(s, update, [...tree.paths, fresh]))).toMatchObject({ status: "conflict" });
    expect(await run(current, s => saveConnectedDraft(s, update, tree.paths))).toMatchObject({ status: "saved" });
    const review = await run(current, s => prepareConnectedDraft(s, { ...update, version: 2 }, tree));
    if (review.status !== "prepared") throw new Error("Missing new-note preview.");
    expect(review.files).toMatchObject([{ path: fresh, before: null, after: saved.draft.markdown }, { path: catalog }]);
    expect(review.files[1]?.after.split(fresh)).toHaveLength(2);
    const published = new Map(files.map(file => [file.path, file.body]));
    for (const file of review.files) published.set(file.path, file.after);
    const collision = { ...current, headRevision: randomBytes(20).toString("hex") };
    await publish(collision, [...published].map(([path, body]) => ({ path, body })));
    expect(await run(collision, s => saveConnectedDraft(s, {
      ...update, sourceRevision: collision.headRevision, version: 2,
    }, [...published.keys()]))).toMatchObject({ status: "conflict", reason: "source", source: saved.draft.markdown });
    const second = { ...collision, userId: other };
    expect(await run(second, s => saveConnectedDraft(s, {
      ...base, path: fresh, sourceRevision: second.headRevision,
    }))).toMatchObject({ status: "saved" });
    const deleted = { ...second, headRevision: randomBytes(20).toString("hex") };
    await publish(deleted);
    expect(await run(deleted, s => saveConnectedDraft(s, {
      ...update, sourceRevision: deleted.headRevision,
    }, tree.paths))).toMatchObject({ status: "conflict", indexed: true, source: null, draft: { markdown: base.markdown } });
  });

  it("allows imperfect private drafts but blocks malformed notes and alterations to accepted history at review", async () => {
    const scope = await connect();
    await run(scope, s => saveConnectedDraft(s, { ...base, markdown: "Incomplete" }));
    const first = { path, sourceRevision, version: 1 };
    expect(await run(scope, s => prepareConnectedDraft(s, first, tree))).toMatchObject({ status: "invalid_candidate" });
    await run(scope, s => saveConnectedDraft(s, { ...base, version: 1 }));
    const [snapshot] = await db.select().from(githubSnapshot).where(eq(githubSnapshot.repositoryId, scope.repositoryId));
    const change = snapshot!.projection.changes[0]!;
    await db.insert(githubAcceptedChange).values({ repositoryId: scope.repositoryId, connectionEpoch: 1, sourceRevision,
      id: change.id, payload: { ...change, summary: "An earlier immutable summary" } });
    expect(await run(scope, s => prepareConnectedDraft(s, { ...first, version: 2 }, tree)))
      .toMatchObject({ status: "invalid_candidate", issues: expect.arrayContaining([expect.objectContaining({ code: "change-rewritten" })]) });
  });

  function editor(scope: Scope) {
    return {
      ...scope, defaultBranch: "main",
      readTree: vi.fn<EditorScope["readTree"]>().mockResolvedValue({ ...tree, treeSha: randomBytes(20).toString("hex") }),
      readPull: vi.fn<EditorScope["readPull"]>().mockResolvedValue({ status: "unavailable" }),
      writePull: vi.fn<EditorScope["writePull"]>().mockResolvedValue({ status: "unavailable" }),
    };
  }

  function openPull(number = 42) {
    return {
      number, branch: "nutshell/draft-" + randomUUID(), url: "https://github.com/test/calendar/pull/" + number,
      status: "open" as const, head: randomBytes(20).toString("hex"), mergeRevision: null,
    };
  }

  type Editor = ReturnType<typeof editor>;
  const preview = { action: "preview" as const, path, version: 1, sourceRevision, expectedHead: null };
  function review(scope: Editor, request: EditorAction) {
    return db.transaction(tx => reviewProposal({ ...scope, tx }, request));
  }
  function observe(scope: Editor) {
    return db.transaction(tx => observeProposal({ ...scope, tx }, path));
  }
  async function reviewed(scope: Editor, version = 1, expectedHead: string | null = null) {
    const request = { ...preview, version, expectedHead };
    const result = await review(scope, request);
    if (result.status !== "ready" || !("digest" in result)) throw new Error("Missing exact private preview.");
    expect(result.files).toEqual([{ path, before: source, after: base.markdown + (version === 1 ? "" : "Update.\n") }]);
    return { ...request, action: "propose" as const, digest: result.digest };
  }

  it("rejects invalid, altered, stale and cross-author previews without a provider write", async () => {
    const scope = editor(await connect());
    const another = editor({ ...scope, userId: other });
    await run(scope, s => saveConnectedDraft(s, { ...base, markdown: "Incomplete" }));
    expect(await review(scope, preview)).toMatchObject({ status: "invalid_candidate" });
    expect(await review(scope, { ...preview, action: "propose", digest: "a".repeat(64) }))
      .toMatchObject({ status: "invalid_candidate" });
    await run(another, s => saveConnectedDraft(s, base));
    const valid = await reviewed(another);
    const injected = { ...valid, changes: [{ path, body: "unreviewed" }] };
    expect(await review(another, injected)).toEqual({ status: "invalid" });
    expect(await review(another, { ...valid, digest: "b".repeat(64) })).toMatchObject({ status: "conflict", reason: "head" });
    expect(await review({ ...another, defaultBranch: "release" }, valid)).toMatchObject({ status: "conflict" });
    await run(another, s => saveConnectedDraft(s, { ...base, version: 1 }));
    expect(await review(another, valid)).toMatchObject({ status: "conflict", reason: "version", draft: { version: 2 } });
    await run(scope, s => saveConnectedDraft(s, { ...base, version: 1 }));
    const second = await review(another, { ...preview, version: 2 });
    if (!("digest" in second) || !second.digest) throw new Error("Missing second review.");
    expect(await review(scope, { ...valid, digest: second.digest, version: 2 })).toMatchObject({ status: "conflict", reason: "head" });
    expect(another.writePull).not.toHaveBeenCalled();
    expect(scope.writePull).not.toHaveBeenCalled();
  });

  it("recovers the same proposal after rollback and updates only its reviewed head, including retries", async () => {
    const scope = editor(await connect());
    const first = openPull();
    scope.writePull.mockResolvedValue(first);
    scope.readPull.mockResolvedValue(first);
    await run(scope, s => saveConnectedDraft(s, base));
    const request = await reviewed(scope);
    expect(scope.writePull).not.toHaveBeenCalled();
    await expect(db.transaction(async tx => {
      const reply = await reviewProposal({ ...scope, tx }, request);
      expect(reply.status).toBe("open");
      throw new Error("Lost local commit");
    })).rejects.toThrow("Lost local commit");
    const result = await review(scope, request);
    if (result.status !== "open" || !result.proposal) throw new Error("Missing recorded proposal.");
    const proposalId = result.proposal.id;
    const firstWrite = { proposalId, path, baseRevision: sourceRevision, changes: [{ path, body: base.markdown }] };
    expect(scope.writePull.mock.calls).toEqual([[firstWrite], [firstWrite]]);
    expect(await review(scope, request)).toEqual(result);
    expect(scope.writePull).toHaveBeenCalledTimes(2);
    const outsider = editor({ ...scope, userId: other });
    const renewed = editor({ ...scope, connectionEpoch: 2 });
    for (const isolated of [outsider, renewed]) {
      expect(await observe(isolated)).toEqual({ status: "ready", proposal: null });
      expect(isolated.readPull).not.toHaveBeenCalled();
    }
    const markdown = base.markdown + "Update.\n";
    await run(scope, s => saveConnectedDraft(s, { ...base, version: 1, markdown }));
    expect(await review(scope, { ...preview, version: 2 })).toMatchObject({ status: "conflict", reason: "head" });
    const update = await reviewed(scope, 2, first.head);
    const expected = { proposalId, path, baseRevision: sourceRevision, pullNumber: first.number, expectedHead: first.head };
    expect(scope.readPull).toHaveBeenLastCalledWith(expected);
    const second = { ...first, head: randomBytes(20).toString("hex") };
    scope.writePull.mockResolvedValue(second);
    const updated = await review(scope, update);
    expect(updated).toMatchObject({ status: "open", proposal: { id: proposalId, headRevision: second.head, draftVersion: 2 } });
    expect(scope.writePull).toHaveBeenLastCalledWith({ ...expected, changes: [{ path, body: markdown }] });
    scope.readPull.mockResolvedValue(second);
    expect(await review(scope, update)).toEqual(updated);
    expect(await review(scope, request)).toMatchObject({ status: "conflict", reason: "head" });
    expect(scope.writePull).toHaveBeenCalledTimes(3);
  });

  it("preserves the recorded proposal and private edits when the provider branch or base moves", async () => {
    const scope = editor(await connect());
    const pull = openPull();
    scope.writePull.mockResolvedValue(pull);
    await run(scope, s => saveConnectedDraft(s, base));
    expect(await review(scope, await reviewed(scope))).toMatchObject({ status: "open" });
    await run(scope, s => saveConnectedDraft(s, { ...base, version: 1, markdown: base.markdown + "Update.\n" }));
    const attempt = { ...preview, version: 2, expectedHead: pull.head };
    const retained = { status: "conflict", proposal: { headRevision: pull.head, draftVersion: 1 }, draft: { version: 2 } };
    scope.readPull.mockResolvedValue({ ...pull, head: randomBytes(20).toString("hex") });
    expect(await review(scope, attempt)).toMatchObject({ ...retained, reason: "head" });
    expect(await review({ ...scope, headRevision: randomBytes(20).toString("hex") }, attempt))
      .toMatchObject({ ...retained, reason: "source" });
    expect(scope.writePull).toHaveBeenCalledTimes(1);
    scope.readPull.mockResolvedValue(pull);
    const request = await reviewed(scope, 2, pull.head);
    scope.writePull.mockResolvedValueOnce({ status: "conflict" }).mockResolvedValueOnce({ status: "stale" });
    expect(await review(scope, request)).toMatchObject({ ...retained, reason: "head" });
    expect(await review(scope, request)).toMatchObject({ ...retained, reason: "source" });
    expect(await observe(scope)).toMatchObject({ status: "ready", proposal: retained.proposal });
  });

  it.each(["exact", "newer", "changed", "later"])("retires only the exact indexed merge and draft version (%s)", async scenario => {
    const scope = editor(await connect());
    const pull = openPull();
    scope.writePull.mockResolvedValue(pull);
    await run(scope, s => saveConnectedDraft(s, base));
    expect(await review(scope, await reviewed(scope))).toMatchObject({ status: "open" });
    if (scenario === "newer") await run(scope, s => saveConnectedDraft(s, { ...base, version: 1 }));
    const mergeRevision = randomBytes(20).toString("hex");
    scope.readPull.mockResolvedValue({ ...pull, status: "merged", mergeRevision });
    const current = { ...scope, headRevision: scenario === "later" ? randomBytes(20).toString("hex") : mergeRevision };
    const merged = { status: "ready", proposal: { status: "merged", mergeRevision } };
    expect(await observe(current)).toMatchObject(merged);
    const expected = { markdown: base.markdown, version: scenario === "newer" ? 2 : 1 };
    expect(await run(current, s => readConnectedDraft(s, path))).toMatchObject({ indexed: false, draft: expected });
    const body = scenario === "changed" ? base.markdown + "Different merge.\n" : base.markdown;
    await publish(current, files.map(file => file.path === path ? { path, body } : file));
    expect(await observe(current)).toMatchObject(merged);
    expect(await run(current, s => readConnectedDraft(s, path))).toMatchObject(scenario === "exact"
      ? { status: "ready", source: body, draft: null }
      : { status: "conflict", indexed: true, source: body, draft: expected });
    expect(scope.readPull).toHaveBeenCalledTimes(1);
  });
});
