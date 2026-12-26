import { randomBytes, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import type { AgentCapture, AgentEvidence } from "@nutshell/core/snapshot";
import { eq, sql } from "drizzle-orm";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import pg from "pg";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  deletePendingEvidence, findAgentOwner, issueAgent, listAgentEvidence, readAgentImage,
  resolveAgentEvidence, revokeAgent, uploadAgentEvidence, type EvidenceScope,
} from "./agent-evidence.ts";
import { requireLocalDatabaseUrl } from "./config.ts";
import { lockLivePublication } from "./github-live-sync.ts";
import { screenshotDigest } from "./local-screenshot-store.ts";
import {
  account, agentCredential, agentImage, githubAcceptedChange, githubRepositoryAssociation,
  installation, membership, repository, user,
} from "./schema.ts";

const capture: AgentCapture = {
  entity_id: "calendar", route: "/calendar", state: "month", environment: "controlled",
  viewport: { width: 6, height: 4 }, method: "browser", source_revision: "a".repeat(40),
  source_digest: "b".repeat(64), captured_at: "2026-12-25T12:00:00Z",
};
const repositoryName = "example/calendar";
type InventoryScope = EvidenceScope & { sessionId: string };

it("refuses malformed credentials and restricted operations before database use", async () => {
  const owner = { role: "owner" } as InventoryScope;
  for (const days of [0, 31, 1.5]) expect(await issueAgent(owner, "Review", days)).toBeNull();
  for (const name of ["  ", "ab\ncd", "x".repeat(81)]) expect(await issueAgent(owner, name, 1)).toBeNull();
  expect(await revokeAgent(owner, "bogus")).toBe(false);
  expect(await findAgentOwner(drizzle.mock(), 17, "invalid")).toBeNull();
  for (const role of ["viewer", "member", "manager"] as const) {
    const other = { ...owner, role };
    expect(await issueAgent(other, "Review", 1)).toBeNull();
    expect(await revokeAgent(other, randomUUID())).toBe(false);
    expect(await listAgentEvidence(other)).toBeNull();
    expect(await deletePendingEvidence(other, "asset_" + randomUUID())).toBe(false);
  }
});

describe.skipIf(process.env.NUTSHELL_VERIFY !== "1")("private agent evidence in PostgreSQL", () => {
  const schema = "agent_test_" + randomBytes(12).toString("hex");
  let created = false;
  let pool: pg.Pool;
  let db: NodePgDatabase;
  let bytes: Buffer;
  let nextId = 1_000;
  type Actor = Omit<InventoryScope, "tx">;

  beforeAll(async () => {
    const connectionString = requireLocalDatabaseUrl(process.env.TEST_DATABASE_URL, "Verification database", "nutshell_alpha_test");
    pool = new pg.Pool({ connectionString, options: "-c search_path=" + schema, connectionTimeoutMillis: 10_000 });
    await pool.query("CREATE SCHEMA " + schema);
    created = true;
    db = drizzle(pool);
    const migrations = readMigrationFiles({ migrationsFolder: fileURLToPath(new URL("../migrations", import.meta.url)) });
    for (const migration of migrations) await pool.query(migration.sql.join("\n"));
    bytes = await sharp({ create: { ...capture.viewport, channels: 3, background: "#4a4424" } })
      .withMetadata().png().toBuffer();
  }, 30_000);

  afterAll(async () => {
    try {
      if (created) await pool.query("DROP SCHEMA " + schema + " CASCADE");
    } finally {
      await pool?.end();
    }
  });

  function run<T>(actor: Actor, op: (scope: InventoryScope) => Promise<T>) {
    return db.transaction(tx => op({ ...actor, tx }));
  }

  async function workspace() {
    const repositoryId = nextId++;
    const githubId = String(nextId++);
    const userId = randomUUID();
    const owner: Actor = { repositoryId, repositoryName, connectionEpoch: 1, githubId, userId, role: "owner", sessionId: randomUUID() };
    const viewer: Actor = { ...owner, role: "viewer", userId: randomUUID(), githubId: String(nextId++) };
    await db.insert(installation).values({ id: repositoryId });
    await db.insert(repository).values({ id: repositoryId, installationId: repositoryId, name: repositoryName, description: "" });
    const association = { repositoryId, repositoryNodeId: randomUUID(), ownerId: nextId++ };
    await db.insert(githubRepositoryAssociation).values(association);
    for (const actor of [owner, viewer]) {
      await db.insert(user).values({ id: actor.userId, name: "Reviewer", email: actor.userId + "@example.test" });
      await db.insert(account).values({ id: randomUUID(), userId: actor.userId, providerId: "github",
        accountId: actor.githubId, accessToken: "isolated" });
      await db.insert(membership).values({ repositoryId, userId: actor.userId, githubId: actor.githubId, role: actor.role });
    }
    const agent = await run(owner, scope => issueAgent(scope, "Calendar upkeep", 30));
    if (!agent) throw new Error("Could not issue a test credential.");
    const { id, token } = agent;
    const input = { repository: repositoryName, mimeType: "image/png", bytes, capture };
    const upload = () => run(owner, scope => uploadAgentEvidence(scope, token, input));
    return { owner, viewer, input, id, token, upload, association, lookup: () => findAgentOwner(db, repositoryId, token) };
  }

  async function accept(actor: Actor, evidence: AgentEvidence, target: Pick<NodePgDatabase, "insert"> = db) {
    const id = randomUUID();
    await target.insert(githubAcceptedChange).values({
      repositoryId: actor.repositoryId, connectionEpoch: actor.connectionEpoch, id,
      sourceRevision: "d".repeat(40), sourceDigest: evidence.source_digest,
      payload: {
        schema_version: 1, id, change_type: "changed", entity_ids: [capture.entity_id], summary: "Calendar month layout",
        technical_summary: "Updated the calendar grid", product_impact: "user_visible", rationale: "Make month views legible",
        memory_paths: [], evidence: [evidence],
      },
    });
  }

  it("isolates the token by repository, issuer and expiry and never lists its secret", async () => {
    const { owner, lookup, token, id, input, upload } = await workspace();
    const other = await workspace();
    expect(await lookup()).toEqual({ githubId: owner.githubId, userId: owner.userId });
    expect(await findAgentOwner(db, other.owner.repositoryId, token)).toBeNull();
    expect(await run(other.owner, scope => uploadAgentEvidence(scope, token, input))).toBeNull();
    expect(await run(other.owner, scope => revokeAgent(scope, id))).toBe(false);
    const [stored] = await db.select().from(agentCredential).where(eq(agentCredential.id, id));
    expect(stored?.tokenDigest).toMatch(/^[a-f0-9]{64}$/u);
    const listed = await run(owner, listAgentEvidence);
    expect(listed?.agents).toEqual([{ id, name: "Calendar upkeep", expiresAt: expect.any(String), revoked: false }]);
    expect(JSON.stringify(listed).includes(token)).toBe(false);
    await db.update(agentCredential).set({
      createdAt: sql`now() - interval '2 days'`, expiresAt: sql`now() - interval '1 day'`,
    }).where(eq(agentCredential.id, id));
    expect(await lookup()).toBeNull();
    expect(await upload()).toBeNull();
  });

  it("refuses wrong remotes, mismatched capture fields, corrupt input and stale credentials", async () => {
    const { owner, upload, input, token, id, lookup } = await workspace();
    for (const invalid of [
      { ...input, repository: "example/unrelated" }, { ...input, mimeType: "image/jpeg" },
      { ...input, capture: { ...capture, route: "/login?token=secret" } },
      { ...input, capture: { ...capture, viewport: { width: 12, height: 4 } } },
      { ...input, bytes: bytes.subarray(0, 12) },
    ]) expect(await run(owner, scope => uploadAgentEvidence(scope, token, invalid))).toBeNull();
    expect((await run(owner, listAgentEvidence))?.pending).toEqual([]);
    expect(await lookup()).not.toBeNull();
    expect(await run(owner, scope => revokeAgent(scope, id))).toBe(true);
    expect(await lookup()).toBeNull();
    expect(await upload()).toBeNull();
  });

  it("deduplicates concurrent uploads and keeps only the sanitized raster", async () => {
    const { owner, viewer, id, upload } = await workspace();
    const [first, second] = await Promise.all([upload(), upload()]);
    expect(first).toMatchObject({ ...capture, agent_id: id });
    expect(second).toEqual(first);
    expect((await run(owner, listAgentEvidence))?.pending).toEqual([first]);
    const assetId = first!.asset_id;
    const image = await run(owner, scope => readAgentImage(scope, assetId));
    expect(image?.mimeType).toBe("image/png");
    expect(screenshotDigest(image!.bytes)).toBe(first!.sha256);
    expect((await sharp(bytes).metadata()).exif).toBeDefined();
    expect((await sharp(image!.bytes).metadata()).exif).toBeUndefined();
    expect(await run(viewer, scope => readAgentImage(scope, assetId))).toBeNull();
    expect(await run(viewer, scope => resolveAgentEvidence(scope, first!))).toBeNull();
    expect(await run(owner, scope => deletePendingEvidence(scope, assetId))).toBe(true);
    expect(await run(owner, scope => readAgentImage(scope, assetId))).toBeNull();
    expect((await run(owner, listAgentEvidence))?.pending).toEqual([]);
  });

  it("requires exact accepted metadata, persists attribution after revocation, and checks integrity on each read", async () => {
    const { owner, viewer, id, upload } = await workspace();
    const other = await workspace();
    const evidence = (await upload())!;
    const assetId = evidence.asset_id;
    await accept(owner, { ...evidence, state: "another screen" });
    expect(await run(viewer, scope => readAgentImage(scope, assetId))).toBeNull();
    expect(await run(owner, scope => resolveAgentEvidence(scope, { ...evidence, state: "another screen" }))).toBeNull();
    await accept(owner, evidence);
    expect(await run(owner, scope => revokeAgent(scope, id))).toBe(true);
    expect((await run(owner, listAgentEvidence))?.pending).toEqual([]);
    expect(await run(owner, scope => deletePendingEvidence(scope, assetId))).toBe(false);
    expect(await run(viewer, scope => resolveAgentEvidence(scope, evidence))).toEqual({ name: "Calendar upkeep" });
    expect(await run(viewer, scope => readAgentImage(scope, assetId))).not.toBeNull();
    expect(await run(other.owner, scope => readAgentImage(scope, assetId))).toBeNull();
    expect(await run({ ...viewer, connectionEpoch: 2 }, scope => readAgentImage(scope, assetId))).toBeNull();
    await db.update(agentImage).set({ bytes: Buffer.from("broken") }).where(eq(agentImage.id, assetId));
    expect(await run(viewer, scope => readAgentImage(scope, assetId))).toBeNull();
    expect(await upload()).toBeNull();
  });

  it("prevents orphan images if the caller aborts after an upload", async () => {
    const { owner, token, input } = await workspace();
    await expect(run(owner, async scope => {
      expect(await uploadAgentEvidence(scope, token, input)).not.toBeNull();
      throw new Error("Test rollback");
    })).rejects.toThrow("Test rollback");
    expect((await run(owner, listAgentEvidence))?.pending).toEqual([]);
  });

  it("traverses both inventories across timestamp ties, discarded boundaries and accepted uploads", async () => {
    const { owner, id, upload } = await workspace();
    const other = await workspace();
    const template = (await upload())!;
    await accept(owner, template);
    const connection = { repositoryId: owner.repositoryId, connectionEpoch: owner.connectionEpoch };
    const createdAt = sql`timestamptz '2025-01-15 08:00:00.123456+00'`;
    const agents = Array.from({ length: 33 }, (_, i) => ({
      ...connection, id: randomUUID(), userId: owner.userId, githubId: owner.githubId, name: "Earlier " + i, createdAt,
      tokenDigest: randomBytes(32).toString("hex"), expiresAt: sql`timestamptz '2025-01-16 08:00:00+00'`,
    }));
    await db.insert(agentCredential).values(agents);
    const rows = Array.from({ length: 66 }, () => {
      const assetId = "asset_" + randomUUID();
      const evidence = { ...template, asset_id: assetId, capture_ref: "capture_" + randomUUID() };
      return { ...connection, id: assetId, evidence, createdAt, agentId: id,
        requestDigest: randomBytes(32).toString("hex"), mimeType: "image/png" as const, bytes };
    });
    await db.insert(agentImage).values(rows);
    const first = await run(owner, listAgentEvidence);
    if (!first?.next) throw new Error("Missing first inventory page.");
    expect(first.agents).toHaveLength(30);
    expect(first.pending).toHaveLength(30);
    const load = (actor: Actor, cursor: string) => run(actor, scope => listAgentEvidence(scope, cursor));
    for (const actor of [other.owner, { ...owner, connectionEpoch: 2 }, { ...owner, sessionId: randomUUID() }]) {
      expect(await load(actor, first.next)).toBeNull();
    }
    expect(await load(owner, first.next + "x")).toBeNull();
    const boundary = first.pending.at(-1)!;
    expect(await run(owner, scope => deletePendingEvidence(scope, boundary.asset_id))).toBe(true);
    const second = await load(owner, first.next);
    if (!second?.next) throw new Error("Missing second inventory page.");
    expect(second.agents).toHaveLength(4);
    expect(second.pending).toHaveLength(30);
    await accept(owner, second.pending.at(-1)!);
    const third = await load(owner, second.next);
    if (!third) throw new Error("Missing final inventory page.");
    expect(third.next).toBeUndefined();
    expect(third.agents).toEqual([]);
    expect(third.pending).toHaveLength(6);
    const all = [first, second, third];
    expect(all.flatMap(page => page.pending.map(row => row.asset_id)).sort()).toEqual(rows.map(row => row.id).sort());
    expect(all.flatMap(page => page.agents.map(row => row.id)).sort()).toEqual([id, ...agents.map(row => row.id)].sort());
    expect(await run(owner, scope => deletePendingEvidence(scope, third.pending[0]!.asset_id))).toBe(true);
  });

  it("makes explicit cleanup repeatable without touching a retry, another connection or accepted evidence", async () => {
    const { owner, viewer, upload } = await workspace();
    const other = await workspace();
    const initial = (await upload())!;
    const discard = (actor: Actor, item: AgentEvidence) => run(actor, scope => deletePendingEvidence(scope, item.asset_id));
    await accept(owner, { ...initial, state: "unrelated declaration" });
    expect(await discard(viewer, initial)).toBe(false);
    expect(await discard(other.owner, initial)).toBe(true);
    expect(await upload()).toEqual(initial);
    expect((await run(owner, listAgentEvidence))?.pending).toEqual([initial]);
    expect(await Promise.all([discard(owner, initial), discard(owner, initial)])).toEqual([true, true]);
    const replacement = (await upload())!;
    expect(replacement.asset_id).not.toBe(initial.asset_id);
    expect(await discard(owner, initial)).toBe(true);
    expect((await run(owner, listAgentEvidence))?.pending).toEqual([replacement]);
    await accept(owner, replacement);
    expect(await upload()).toEqual(replacement);
    expect(await discard(owner, replacement)).toBe(false);
    expect(await run(viewer, scope => readAgentImage(scope, replacement.asset_id))).not.toBeNull();
  });

  it("waits for competing publication and checks its committed acceptance before discarding", async () => {
    const { owner, association, upload } = await workspace();
    const evidence = (await upload())!;
    await db.transaction(async tx => {
      expect(await lockLivePublication(tx, { ...association, installationId: owner.repositoryId, connectionEpoch: 1 })).toBe(true);
      await accept(owner, evidence, tx);
      await expect(run(owner, async scope => {
        await scope.tx.execute(sql`set local lock_timeout = '150ms'`);
        return deletePendingEvidence(scope, evidence.asset_id);
      })).rejects.toMatchObject({ cause: { code: "55P03" } });
    });
    expect(await run(owner, scope => deletePendingEvidence(scope, evidence.asset_id))).toBe(false);
    expect(await run(owner, scope => readAgentImage(scope, evidence.asset_id))).not.toBeNull();
  });

  it("permanently withdraws delegated access on ownership transfer, provider revocation or epoch change", async () => {
    const moved = await workspace();
    const owner = eq(membership.userId, moved.owner.userId);
    await db.update(membership).set({ role: "manager" }).where(owner);
    await db.update(membership).set({ role: "owner" }).where(owner);
    expect(await moved.lookup()).toBeNull();
    const revoked = await workspace();
    const linked = eq(account.userId, revoked.owner.userId);
    await db.update(account).set({ accessToken: null }).where(linked);
    await db.update(account).set({ accessToken: "new-grant" }).where(linked);
    expect(await revoked.lookup()).toBeNull();
    const reconnected = await workspace();
    const current = eq(installation.id, reconnected.owner.repositoryId);
    await db.update(installation).set({ active: false }).where(current);
    await db.update(installation).set({ active: true }).where(current);
    expect(await reconnected.lookup()).toBeNull();
  });
});
