import { randomBytes, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { and, eq } from "drizzle-orm";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { findAgentOwner, issueAgent } from "./agent-evidence.ts";
import { requireLocalDatabaseUrl } from "./config.ts";
import type { GitHubRepositoryAccess } from "./github-app-repository.ts";
import { createGitHubLiveOnboarding } from "./github-live-onboarding.ts";
import { bindGitHubProof } from "./github-session-proof.ts";
import {
  account, agentCredential, chatRoom, githubSessionProof, installation, membership, repository, session, taskNotification,
  teamTask, user, workspaceAudit, workspaceOffer,
} from "./schema.ts";

const owner = { userId: "owner", sessionId: "owner-session", githubId: "7101", token: "ghu_controlled_owner" };
const second = { userId: "second", sessionId: "second-session", githubId: "7102", token: "ghu_controlled_second" };
const people = [owner, second];
const conflict = { status: "conflict" };
const denied = { status: "denied" };

describe.skipIf(process.env.NUTSHELL_VERIFY !== "1")("explicit GitHub reconnect in PostgreSQL", () => {
  const schema = "github_reconnect_test_" + randomBytes(12).toString("hex");
  let db: NodePgDatabase;
  let pool: pg.Pool;
  let created = false;
  let nextId = 300;

  beforeAll(async () => {
    const connectionString = requireLocalDatabaseUrl(process.env.TEST_DATABASE_URL, "Verification database", "nutshell_alpha_test");
    pool = new pg.Pool({ connectionString, options: "-c search_path=" + schema, connectionTimeoutMillis: 10_000 });
    await pool.query("CREATE SCHEMA " + schema);
    created = true;
    db = drizzle(pool);
    const migrations = readMigrationFiles({ migrationsFolder: fileURLToPath(new URL("../migrations", import.meta.url)) });
    for (const migration of migrations) await pool.query(migration.sql.join("\n"));
    for (const actor of people) {
      const { userId, sessionId, githubId } = actor;
      await db.insert(user).values({ id: userId, name: userId, email: userId + "@example.test" });
      await db.insert(session).values({ id: sessionId, userId, token: randomUUID(), expiresAt: new Date(Date.now() + 3_600_000) });
      await db.insert(account).values({ userId, id: randomUUID(), providerId: "github", accountId: githubId,
        accessToken: actor.token, refreshToken: "ghr_controlled_refresh" });
      expect(await bindGitHubProof(db, actor, githubId)).toBe(true);
    }
  }, 30_000);

  afterAll(async () => {
    try {
      if (created) await pool.query("DROP SCHEMA " + schema + " CASCADE");
    } finally {
      await pool?.end();
    }
  });

  async function connected(installationId = ++nextId, ownerId = 50) {
    const repositoryId = ++nextId;
    const input = { repositoryId, installationId };
    const identity = { id: repositoryId, installationId, ownerId, nodeId: randomUUID(), owner: "test",
      name: "planner-" + repositoryId, defaultBranch: "main" };
    const result = { status: "connected", repositoryId: String(repositoryId) };
    const person = (token: string) => people.find(actor => actor.token === token)!;
    const admin: GitHubRepositoryAccess = { userId: Number(owner.githubId), role: "admin", identity,
      canRead: true, canWrite: true, canConfigure: true };
    const verify = vi.fn(async (token: string): Promise<GitHubRepositoryAccess> => ({
      ...admin, userId: Number(person(token).githubId),
    }));
    const candidate = { ...input, owner: identity.owner, name: identity.name };
    const service = createGitHubLiveOnboarding(db, {
      getAccessToken: async userId => {
        const actor = people.find(candidate => candidate.userId === userId)!;
        return { status: "ready", accessToken: actor.token, accountId: actor.githubId };
      },
      repository: {
        discoverConnections: async token => ({ userId: Number(person(token).githubId),
          installationUrl: "https://github.com/apps/nutshell-test/installations/new", candidates: [candidate] }),
        verifyCurrentUserAccess: verify,
      },
    }, { requireProof: true });
    expect(await service.connect(owner, input)).toEqual(result);
    const selected = eq(repository.id, repositoryId);
    async function state() {
      const [row] = await db.select().from(repository).where(selected);
      return row!;
    }
    async function revokeInstallation() {
      await db.update(installation).set({ active: false }).where(eq(installation.id, installationId));
      return { ...input, connectionEpoch: (await state()).connectionEpoch };
    }
    async function disconnect() {
      await db.update(repository).set({ active: false }).where(selected);
      return { ...input, connectionEpoch: (await state()).connectionEpoch };
    }
    function reinstallWithoutWebhook() {
      candidate.installationId = ++nextId;
      admin.identity = { ...admin.identity, installationId: candidate.installationId };
      return { ...input, installationId: candidate.installationId, connectionEpoch: 1 };
    }
    return { service, input, candidate, verify, admin, result, disconnect, revokeInstallation, reinstallWithoutWebhook, state };
  }

  async function populate({ repositoryId, owner: login, name }: { repositoryId: number; owner: string; name: string }) {
    const prior = { repositoryId, connectionEpoch: 1 };
    const member = { repositoryId, userId: second.userId, githubId: second.githubId, role: "manager" as const };
    await db.insert(membership).values(member);
    await db.insert(workspaceOffer).values({ ...prior, issuerGithubId: owner.githubId, githubId: second.githubId, role: "owner" });
    const taskId = randomUUID();
    await db.insert(teamTask).values({ ...prior, id: taskId, creatorId: owner.userId, assigneeId: owner.userId, title: "Private task" });
    await db.insert(taskNotification).values({ ...prior, taskId, userId: owner.userId, taskVersion: 1, kind: "assigned" });
    const agent = await db.transaction(tx => issueAgent({ ...prior, tx, userId: owner.userId, githubId: owner.githubId,
      role: "owner", repositoryName: login + "/" + name }, "Capture", 1));
    if (!agent) throw new Error("Missing test agent.");
    expect(await findAgentOwner(db, repositoryId, agent.token)).toMatchObject({ userId: owner.userId });
    return { agent, taskId };
  }

  it("keeps discovery and ordinary connect read-only on a disabled repository and starts a clean Owner workspace", async () => {
    const { service, input, result, candidate, disconnect, state } = await connected();
    const { repositoryId } = input;
    const { agent, taskId } = await populate(candidate);
    const request = await disconnect();
    expect(await service.list(owner)).toMatchObject({ candidates: [{ ...candidate, reconnectEpoch: request.connectionEpoch }] });
    const visible = await service.list(second);
    if (visible.status !== "ready") throw new Error("Missing GitHub candidates.");
    expect(visible.candidates).toEqual([candidate]);
    expect(await service.connect(owner, request)).toEqual(conflict);
    expect(await service.reconnect(second, request)).toEqual(conflict);
    expect(await service.reconnect(owner, { ...request, connectionEpoch: 1 })).toEqual(conflict);
    expect(await state()).toMatchObject({ active: false, connectionEpoch: request.connectionEpoch });
    expect(await db.select().from(workspaceOffer).where(eq(workspaceOffer.repositoryId, repositoryId))).toEqual([]);
    expect(await db.select().from(agentCredential).where(eq(agentCredential.id, agent.id)))
      .toMatchObject([{ revokedAt: expect.any(Date) }]);
    expect(await db.select().from(taskNotification).where(eq(taskNotification.taskId, taskId)))
      .toMatchObject([{ hidden: true, mail: "cancelled" }]);

    // Simulate an inactive repository retained from before the retirement trigger.
    await db.update(membership).set({ active: true }).where(and(eq(membership.repositoryId, repositoryId),
      eq(membership.userId, second.userId)));
    expect(await service.reconnect(owner, request)).toEqual(result);
    const current = await state();
    expect(current.active).toBe(true);
    expect(current.connectionEpoch).toBeGreaterThan(request.connectionEpoch);
    expect(await db.select().from(membership).where(and(eq(membership.repositoryId, repositoryId), eq(membership.active, true))))
      .toMatchObject([{ userId: owner.userId, role: "owner" }]);
    expect(await service.connect(second, input)).toEqual(denied);
    expect(await findAgentOwner(db, repositoryId, agent.token)).toBeNull();
    expect(await db.select().from(teamTask).where(eq(teamTask.id, taskId))).toMatchObject([{ connectionEpoch: 1 }]);
    expect(await db.select().from(chatRoom).where(and(eq(chatRoom.repositoryId, repositoryId),
      eq(chatRoom.connectionEpoch, current.connectionEpoch)))).toMatchObject([{ kind: "board", lastSequence: 0 }]);
    expect(await service.reconnect(owner, request)).toEqual(conflict);
    expect(await service.reconnect(owner, { ...request, connectionEpoch: current.connectionEpoch })).toEqual(conflict);
    expect(await db.select().from(workspaceAudit).where(and(eq(workspaceAudit.repositoryId, repositoryId),
      eq(workspaceAudit.action, "reconnect")))).toMatchObject([{ connectionEpoch: current.connectionEpoch,
      actorGithubId: owner.githubId, targetGithubId: owner.githubId, role: "owner" }]);
  });

  it("recovers only the selected repository after a reinstall without a revocation webhook", async () => {
    const { service, input, candidate, reinstallWithoutWebhook, state, result, admin, verify } = await connected();
    const sibling = await connected(input.installationId);
    const { repositoryId } = input;
    const { agent, taskId } = await populate(candidate);
    const before = await state();
    const other = await sibling.state();
    const unchanged = await service.list(owner);
    if (unchanged.status !== "ready") throw new Error("Missing GitHub candidates.");
    expect(unchanged.candidates).toEqual([candidate]);
    const request = reinstallWithoutWebhook();
    expect(await service.list(owner)).toMatchObject({ candidates: [{ ...candidate, reconnectEpoch: before.connectionEpoch }] });
    const visible = await service.list(second);
    if (visible.status !== "ready") throw new Error("Missing GitHub candidates.");
    expect(visible.candidates).toEqual([candidate]);
    expect(await service.connect(owner, request)).toEqual(conflict);
    expect(await service.reconnect(second, request)).toEqual(conflict);
    verify.mockResolvedValueOnce({ ...admin, canConfigure: false });
    expect(await service.reconnect(owner, request)).toEqual(denied);
    for (const change of [{ ownerId: 51 }, { nodeId: randomUUID() }]) {
      verify.mockResolvedValueOnce({ ...admin, identity: { ...admin.identity, ...change } });
      expect(await service.reconnect(owner, request)).toEqual(conflict);
    }
    expect(await state()).toEqual(before);
    expect(await db.select().from(installation).where(eq(installation.id, request.installationId))).toEqual([]);
    expect(await findAgentOwner(db, repositoryId, agent.token)).toMatchObject({ userId: owner.userId });

    expect(await service.reconnect(owner, request)).toEqual(result);
    expect(await state()).toMatchObject({ active: true, installationId: request.installationId, connectionEpoch: before.connectionEpoch + 2 });
    expect(await sibling.state()).toEqual(other);
    expect(await db.select().from(membership).where(and(eq(membership.repositoryId, repositoryId), eq(membership.active, true))))
      .toMatchObject([{ userId: owner.userId, role: "owner" }]);
    expect(await db.select().from(workspaceOffer).where(eq(workspaceOffer.repositoryId, repositoryId))).toEqual([]);
    expect(await db.select().from(agentCredential).where(eq(agentCredential.id, agent.id)))
      .toMatchObject([{ revokedAt: expect.any(Date) }]);
    expect(await db.select().from(taskNotification).where(eq(taskNotification.taskId, taskId)))
      .toMatchObject([{ hidden: true, mail: "cancelled" }]);
    expect(await service.reconnect(owner, request)).toEqual(conflict);
    expect(await service.connect(second, request)).toEqual(denied);
  });

  it("refuses a replacement when the old installation is revoked during GitHub verification", async () => {
    const { service, input, admin, verify, reinstallWithoutWebhook, revokeInstallation, state } = await connected();
    const request = reinstallWithoutWebhook();
    verify.mockImplementationOnce(async () => {
      await revokeInstallation();
      return admin;
    });
    expect(await service.reconnect(owner, request)).toEqual(conflict);
    expect(await state()).toMatchObject({ installationId: input.installationId, connectionEpoch: request.connectionEpoch + 1 });
    expect(await db.select().from(installation).where(eq(installation.id, request.installationId))).toEqual([]);
  });

  it("restores an installation only for the selected repository, invalidating stale sibling confirmations", async () => {
    const selected = await connected();
    const sibling = await connected(selected.input.installationId);
    const request = await selected.revokeInstallation();
    const previous = await sibling.state();
    expect(previous.active).toBe(true);
    expect(await selected.service.connect(owner, selected.input)).toEqual(conflict);
    expect(await sibling.service.list(owner)).toMatchObject({ candidates: [{ reconnectEpoch: previous.connectionEpoch }] });
    expect(await selected.service.reconnect(owner, request)).toEqual(selected.result);
    expect(await selected.state()).toMatchObject({ active: true });
    const retired = await sibling.state();
    expect(retired.active).toBe(false);
    expect(retired.connectionEpoch).toBeGreaterThan(previous.connectionEpoch);
    expect(await sibling.service.reconnect(owner, { ...sibling.input, connectionEpoch: previous.connectionEpoch })).toEqual(conflict);
    expect(await sibling.service.connect(owner, sibling.input)).toEqual(conflict);
    expect(await sibling.service.reconnect(owner, { ...sibling.input, connectionEpoch: retired.connectionEpoch })).toEqual(sibling.result);
  });

  it("respects the current Owner binding after transfer, including both the user and linked GitHub identity", async () => {
    const { input, candidate, service, disconnect, result } = await connected();
    const selected = eq(membership.repositoryId, input.repositoryId);
    await db.update(membership).set({ role: "manager" }).where(selected);
    await db.insert(membership).values({ repositoryId: input.repositoryId, userId: second.userId,
      githubId: second.githubId, role: "owner" });
    const request = await disconnect();
    expect(await service.reconnect(owner, request)).toEqual(conflict);
    expect(await service.list(second)).toMatchObject({ candidates: [{ ...candidate, reconnectEpoch: request.connectionEpoch }] });
    const activeOwner = and(selected, eq(membership.role, "owner"));
    await db.update(membership).set({ githubId: owner.githubId }).where(activeOwner);
    for (const actor of people) {
      expect(await service.reconnect(actor, request)).toEqual(conflict);
      const list = await service.list(actor);
      if (list.status !== "ready") throw new Error("Missing provider discovery.");
      expect(list.candidates).toEqual([candidate]);
    }
    await db.update(membership).set({ githubId: second.githubId }).where(activeOwner);
    expect(await service.reconnect(second, request)).toEqual(result);
  });

  it("rolls back all sibling and installation transitions if the audit cannot be committed", async () => {
    const selected = await connected();
    const sibling = await connected(selected.input.installationId);
    const request = await selected.revokeInstallation();
    const previous = [await selected.state(), await sibling.state()];
    await pool.query("ALTER TABLE workspace_audit ADD CONSTRAINT fail_reconnect CHECK (action <> 'reconnect') NOT VALID");
    try {
      expect(await selected.service.reconnect(owner, request)).toEqual({ status: "unavailable" });
      expect([await selected.state(), await sibling.state()]).toEqual(previous);
      expect(await db.select().from(installation).where(eq(installation.id, request.installationId)))
        .toEqual([{ id: request.installationId, active: false }]);
    } finally {
      await pool.query("ALTER TABLE workspace_audit DROP CONSTRAINT fail_reconnect");
    }
  });

  it("requires a current administrator, immutable repository and account IDs for a reinstall, but accepts a rename", async () => {
    const { service, admin, result, revokeInstallation, verify, state } = await connected();
    const request = { ...await revokeInstallation(), installationId: ++nextId };
    const identity = { ...admin.identity, installationId: request.installationId, name: "renamed" };
    const access = { ...admin, identity };
    for (const grant of [{ ...access, canConfigure: false }, { ...access, canWrite: false }, { ...access, role: "write" },
      { ...access, userId: Number(second.githubId) }, admin] as const) {
      verify.mockResolvedValueOnce(grant);
      expect(await service.reconnect(owner, request)).toEqual(denied);
    }
    for (const changed of [{ ...identity, ownerId: 49 }, { ...identity, nodeId: randomUUID() }]) {
      verify.mockResolvedValueOnce({ ...access, identity: changed });
      expect(await service.reconnect(owner, request)).toEqual(conflict);
    }
    expect(await db.select().from(installation).where(eq(installation.id, request.installationId))).toEqual([]);
    const unrelated = await connected(++nextId, 49);
    const foreign = await unrelated.revokeInstallation();
    verify.mockResolvedValueOnce({ ...access, identity: { ...identity, installationId: foreign.installationId } });
    expect(await service.reconnect(owner, { ...request, installationId: foreign.installationId })).toEqual(conflict);
    expect(await db.select().from(installation).where(eq(installation.id, foreign.installationId)))
      .toEqual([{ id: foreign.installationId, active: false }]);
    verify.mockResolvedValueOnce(access);
    expect(await service.reconnect(owner, request)).toEqual(result);
    expect(await state()).toMatchObject({ active: true, installationId: request.installationId, name: "test/renamed" });
    expect(await db.select().from(installation).where(eq(installation.id, admin.identity.installationId)))
      .toEqual([{ id: admin.identity.installationId, active: false }]);
  });

  it("rechecks the exact session proof and epoch when provider verification races revocation", async () => {
    const { service, admin, verify, disconnect, revokeInstallation, state } = await connected();
    const request = await disconnect();
    verify.mockImplementationOnce(async () => {
      await db.delete(githubSessionProof).where(eq(githubSessionProof.sessionId, owner.sessionId));
      return admin;
    });
    try {
      expect(await service.reconnect(owner, request)).toEqual({ status: "reauthorize" });
      verify.mockClear();
      expect(await service.reconnect(owner, request)).toEqual({ status: "reauthorize" });
      expect(verify).not.toHaveBeenCalled();
    } finally {
      await bindGitHubProof(db, owner, owner.githubId);
    }
    verify.mockImplementationOnce(async () => {
      await revokeInstallation();
      return admin;
    });
    expect(await service.reconnect(owner, request)).toEqual(conflict);
    const retired = await state();
    expect(retired.active).toBe(false);
    expect(retired.connectionEpoch).toBeGreaterThan(request.connectionEpoch);
  });
});
