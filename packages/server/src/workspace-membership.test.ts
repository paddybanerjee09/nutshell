import { randomBytes, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import type { InviteRole, WorkspaceCommand, WorkspaceRole } from "@nutshell/core/workspace-access";
import { eq, sql } from "drizzle-orm";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { changeControls } from "./account-controls.ts";
import { requireLocalDatabaseUrl } from "./config.ts";
import type { GitHubLiveAssociation } from "./github-live-access.ts";
import { bindGitHubProof } from "./github-session-proof.ts";
import {
  account, githubRepositoryAssociation, githubSessionProof, installation, membership, repository, session,
  user, workspaceAudit, workspaceOffer,
} from "./schema.ts";
import {
  applyWorkspaceCommand, listPendingInvites, readPendingInvite, readWorkspaceAccess, type WorkspaceActor,
} from "./workspace-membership.ts";

it("rejects owner injection, malformed identities and missing verified recipients before any database operation", async () => {
  const db = drizzle.mock();
  const transaction = vi.spyOn(db, "transaction");
  for (const command of [
    { action: "invite", githubId: "22", role: "owner" },
    { action: "invite", githubId: "22", role: "member" },
    { action: "transfer", githubId: "22" },
    { action: "role", githubId: "22", role: "owner" },
    { action: "remove", githubId: "022" },
    { action: "accept", id: randomUUID(), role: "manager" },
    { action: "accept-transfer", id: randomUUID(), admin: true },
  ]) {
    expect(await applyWorkspaceCommand(db, {} as WorkspaceActor, command as WorkspaceCommand)).toEqual({ status: "denied" });
  }
  expect(transaction).not.toHaveBeenCalled();
});

describe.skipIf(process.env.NUTSHELL_VERIFY !== "1")("workspace access in PostgreSQL", () => {
  const schema = "membership_test_" + randomBytes(12).toString("hex");
  let pool: pg.Pool;
  let db: NodePgDatabase;
  let created = false;
  // Keep generated identities outside the legacy seed range (including GitHub ID 123).
  let nextId = 1_000;

  beforeAll(async () => {
    const connectionString = requireLocalDatabaseUrl(process.env.TEST_DATABASE_URL, "Verification database", "nutshell_alpha_test");
    pool = new pg.Pool({ connectionString, options: "-c search_path=" + schema, connectionTimeoutMillis: 10_000 });
    await pool.query("CREATE SCHEMA " + schema);
    created = true;
    db = drizzle(pool);
    // Exercise the real upgrade over pre-role data in a fresh schema, including foreign keys and revocation triggers.
    const migrations = readMigrationFiles({ migrationsFolder: fileURLToPath(new URL("../migrations", import.meta.url)) });
    for (const migration of migrations.slice(0, 16)) await pool.query(migration.sql.join("\n"));
    await pool.query(`
      INSERT INTO auth_user (id, name, email) VALUES ('known', 'A', 'a@example.test'), ('bad', 'B', 'b@example.test');
      INSERT INTO auth_account (id, provider_id, user_id, account_id)
        VALUES ('1', 'github', 'known', '123'), ('2', 'github', 'bad', 'not-a-number');
      INSERT INTO provider_installation (id) VALUES (1);
      INSERT INTO repository (id, installation_id, name, description) VALUES (1, 1, 'legacy', ''), (2, 1, 'fixture', '');
      INSERT INTO github_repository_association (repository_id, owner_id, repository_node_id) VALUES (1, 3, 'legacy-node');
      INSERT INTO repository_membership (repository_id, user_id) VALUES (1, 'known'), (1, 'bad'), (2, 'known');
    `);
    await pool.query(migrations[16]!.sql.join("\n"));
  }, 20_000);

  afterAll(async () => {
    try {
      if (created) await pool.query("DROP SCHEMA " + schema + " CASCADE");
    } finally {
      await pool?.end();
    }
  });

  async function connection() {
    const repositoryId = nextId++;
    const installationId = nextId++;
    const association = { repositoryId, installationId, ownerId: nextId++, repositoryNodeId: randomUUID(), connectionEpoch: 1 };
    await db.insert(installation).values({ id: installationId });
    await db.insert(repository).values({ id: repositoryId, installationId, name: "sample", description: "" });
    await db.insert(githubRepositoryAssociation).values(association);
    return association;
  }

  async function participant(association: GitHubLiveAssociation, role?: WorkspaceRole): Promise<WorkspaceActor> {
    const userId = randomUUID();
    const sessionId = randomUUID();
    const accountRowId = randomUUID();
    const githubId = String(nextId++);
    const actor = { userId, sessionId, githubId, accountRowId, association, admin: false, requireProof: true };
    await db.insert(user).values({ id: userId, name: "Participant", email: userId + "@example.test" });
    await db.insert(session).values({ id: sessionId, userId, token: randomUUID(), expiresAt: new Date(Date.now() + 60_000) });
    await db.insert(account).values({ id: accountRowId, providerId: "github", accountId: githubId, userId,
      accessToken: randomUUID(), refreshToken: randomUUID() });
    expect(await bindGitHubProof(db, actor, githubId)).toBe(true);
    if (role) await db.insert(membership).values({ repositoryId: association.repositoryId, userId, githubId, role });
    return actor;
  }

  async function command(actor: WorkspaceActor, input: WorkspaceCommand, target?: Pick<WorkspaceActor, "userId" | "accountRowId">) {
    return (await applyWorkspaceCommand(db, actor, input, target)).status;
  }

  async function invite(owner: WorkspaceActor, recipient: WorkspaceActor, role: InviteRole = "member") {
    expect(await command(owner, { action: "invite", role, githubId: recipient.githubId }, recipient)).toBe("ok");
    const [offer] = await listPendingInvites(db, recipient.githubId);
    expect(offer).toMatchObject({ githubId: recipient.githubId, repositoryId: owner.association.repositoryId, role });
    return offer!;
  }

  it("backfills linked identities only for live associations and grants no administrative authority", async () => {
    const rows = await db.select().from(membership).where(eq(membership.repositoryId, 1)).orderBy(membership.userId);
    expect(rows).toMatchObject([
      { userId: "bad", role: "viewer", githubId: null },
      { userId: "known", role: "viewer", githubId: "123" },
    ]);
    expect(await db.select().from(membership).where(eq(membership.repositoryId, 2))).toMatchObject([
      { userId: "known", role: "viewer", githubId: null },
    ]);
  });

  it("binds a seven-day invitation to its exact recipient and allows one concurrent acceptance", async () => {
    const scope = await connection();
    const owner = await participant(scope, "owner");
    const recipient = await participant(scope);
    const other = await participant(scope, "manager");
    const offer = await invite(owner, recipient, "manager");
    expect(Math.abs(Date.parse(offer.expiresAt) - Date.now() - 7 * 86_400_000)).toBeLessThan(10_000);
    expect(await command(owner, { action: "invite", role: "viewer", githubId: recipient.githubId }, recipient)).toBe("conflict");
    expect(await readWorkspaceAccess(db, recipient)).toBeNull();
    expect(await readPendingInvite(db, recipient, offer.id)).toMatchObject({ id: offer.id, role: "manager" });
    expect(await readPendingInvite(db, other, offer.id)).toBeNull();
    expect(await command(other, { action: "decline", id: offer.id })).toBe("denied");
    const accept = { action: "accept", id: offer.id } as const;
    expect(await command(other, accept)).toBe("denied");
    expect(await command({ ...recipient, association: await connection() }, accept)).toBe("denied");
    const results = await Promise.all([command(recipient, accept), command(recipient, accept)]);
    expect(results.sort()).toEqual(["denied", "ok"]);
    expect(await listPendingInvites(db, recipient.githubId)).toEqual([]);
    expect(await readWorkspaceAccess(db, recipient)).toEqual({
      role: "manager", githubId: recipient.githubId, members: [], invites: [], transfer: null,
    });
    const records = await db.select().from(workspaceAudit).where(eq(workspaceAudit.offerId, offer.id)).orderBy(workspaceAudit.createdAt);
    expect(records).toMatchObject([
      { action: "invite", actorGithubId: owner.githubId, targetGithubId: recipient.githubId, role: "manager" },
      { action: "accept", actorGithubId: recipient.githubId, role: "manager" },
    ]);
  });

  it("cannot leave a pending invitation after unlink or reuse a stale provider check after relinking", async () => {
    const scope = await connection();
    const owner = await participant(scope, "owner");
    const recipient = await participant(scope);
    const { userId, githubId } = recipient;
    const invite = { action: "invite", role: "member", githubId } as const;
    await db.update(user).set({ emailVerified: true }).where(eq(user.id, userId));
    await db.insert(account).values({ id: randomUUID(), providerId: "credential", userId,
      accountId: userId, password: "test-hash" });
    const [invited, unlinked] = await Promise.all([
      command(owner, invite, recipient),
      changeControls(db, recipient, randomBytes(32).toString("base64url"), { action: "unlink", githubId, leaveCount: 0 }),
    ]);
    expect(unlinked).toBe("ok");
    expect(["ok", "denied"]).toContain(invited);
    const pending = () => db.select().from(workspaceOffer).where(eq(workspaceOffer.githubId, githubId));
    expect(await pending()).toHaveLength(0);
    expect(await command(owner, invite, recipient)).toBe("denied");
    const accountRowId = randomUUID();
    await db.insert(account).values({ id: accountRowId, providerId: "github", accountId: githubId,
      userId, accessToken: randomUUID(), refreshToken: randomUUID() });
    expect(await command(owner, invite, recipient)).toBe("denied");
    expect(await command(owner, invite, { userId: owner.userId, accountRowId })).toBe("denied");
    expect(await pending()).toHaveLength(0);
    expect(await command(owner, invite, { userId, accountRowId })).toBe("ok");
  });

  it("declines an invitation for an inactive member linked under a different GitHub ID", async () => {
    const scope = await connection();
    const owner = await participant(scope, "owner");
    const recipient = await participant(scope);
    await db.insert(membership).values({ repositoryId: scope.repositoryId, userId: recipient.userId,
      githubId: String(nextId++), role: "member", active: false });
    expect(await command(owner, { action: "invite", role: "member", githubId: recipient.githubId }, recipient)).toBe("denied");
    expect(await listPendingInvites(db, recipient.githubId)).toEqual([]);
    expect(await db.select().from(workspaceAudit).where(eq(workspaceAudit.repositoryId, scope.repositoryId))).toEqual([]);
  });

  it("enforces revocation, decline and expiration without enrolling the recipient", async () => {
    const scope = await connection();
    const owner = await participant(scope, "owner");
    const recipient = await participant(scope);
    const revoked = await invite(owner, recipient);
    expect(await command(recipient, { action: "revoke", id: revoked.id })).toBe("denied");
    expect(await command(owner, { action: "revoke", id: revoked.id })).toBe("ok");
    expect(await command(recipient, { action: "accept", id: revoked.id })).toBe("denied");
    const declined = await invite(owner, recipient);
    expect(await command(recipient, { action: "decline", id: declined.id })).toBe("ok");
    expect(await command(recipient, { action: "accept", id: declined.id })).toBe("denied");
    const expired = await invite(owner, recipient);
    await db.update(workspaceOffer).set({ expiresAt: new Date(0) }).where(eq(workspaceOffer.id, expired.id));
    expect(await readPendingInvite(db, recipient, expired.id)).toBeNull();
    expect(await listPendingInvites(db, recipient.githubId)).toEqual([]);
    expect(await command(recipient, { action: "accept", id: expired.id })).toBe("expired");
    expect((await invite(owner, recipient)).id).not.toBe(expired.id);
    expect(await readWorkspaceAccess(db, recipient)).toBeNull();
  });

  it("requires current proof, identity, installation, session and connection at the point of use", async () => {
    const scope = await connection();
    const owner = await participant(scope, "owner");
    const recipient = await participant(scope);
    const offer = await invite(owner, recipient);
    const accept = { action: "accept", id: offer.id } as const;
    for (const actor of [
      { ...recipient, sessionId: owner.sessionId },
      { ...recipient, accountRowId: owner.accountRowId },
      { ...recipient, githubId: owner.githubId },
      { ...recipient, association: { ...scope, ownerId: scope.ownerId + 1 } },
      { ...recipient, association: { ...scope, repositoryNodeId: randomUUID() } },
    ]) {
      expect(await readPendingInvite(db, actor, offer.id)).toBeNull();
      expect(await command(actor, accept)).toBe("denied");
    }
    await db.delete(githubSessionProof).where(eq(githubSessionProof.sessionId, recipient.sessionId));
    expect(await command(recipient, accept)).toBe("denied");
    await bindGitHubProof(db, recipient, recipient.githubId);
    await db.update(session).set({ expiresAt: new Date(0) }).where(eq(session.id, owner.sessionId));
    expect(await readWorkspaceAccess(db, owner)).toBeNull();
    await db.update(installation).set({ active: false }).where(eq(installation.id, scope.installationId));
    expect(await listPendingInvites(db, recipient.githubId)).toEqual([]);
    expect(await command(recipient, accept)).toBe("denied");
    await db.update(installation).set({ active: true }).where(eq(installation.id, scope.installationId));
    expect(await command(recipient, accept)).toBe("denied");
    expect(await command({ ...recipient, association: { ...scope, connectionEpoch: 3 } }, accept)).toBe("denied");
    expect(await listPendingInvites(db, recipient.githubId)).toEqual([]);
  });

  it("applies owner-only downgrades and removals immediately and requires a fresh invite to rejoin", async () => {
    const scope = await connection();
    const owner = await participant(scope, "owner");
    const recipient = await participant(scope);
    const offer = await invite(owner, recipient, "manager");
    const githubId = recipient.githubId;
    expect(await command(recipient, { action: "accept", id: offer.id })).toBe("ok");
    expect(await command({ ...recipient, admin: true }, { action: "remove", githubId: owner.githubId })).toBe("denied");
    expect(await command(owner, { action: "remove", githubId: owner.githubId })).toBe("denied");
    expect(await command(owner, { action: "role", githubId: owner.githubId, role: "manager" })).toBe("denied");
    expect(await command(owner, { action: "role", githubId, role: "viewer" })).toBe("ok");
    expect((await readWorkspaceAccess(db, recipient))?.role).toBe("viewer");
    expect(await command(recipient, { action: "role", githubId, role: "manager" })).toBe("denied");
    expect(await command(owner, { action: "transfer", githubId }, recipient)).toBe("ok");
    const transfer = (await readWorkspaceAccess(db, recipient))!.transfer!;
    expect(await command(owner, { action: "remove", githubId })).toBe("ok");
    expect(await readWorkspaceAccess(db, recipient)).toBeNull();
    expect(await command(recipient, { action: "accept", id: offer.id })).toBe("denied");
    const replacement = await invite(owner, recipient);
    expect(await command(recipient, { action: "accept", id: replacement.id })).toBe("ok");
    expect((await readWorkspaceAccess(db, recipient))?.role).toBe("member");
    expect(await command({ ...recipient, admin: true }, { action: "accept-transfer", id: transfer.id })).toBe("denied");
  });

  it("transfers ownership only on verified administrator acceptance and retires the old owner's invites", async () => {
    const scope = await connection();
    const owner = await participant(scope, "owner");
    const recipient = await participant(scope, "member");
    const manager = await participant(scope, "manager");
    const outsider = await participant(scope);
    await expect(db.update(membership).set({ role: "owner" }).where(eq(membership.userId, recipient.userId))).rejects.toThrow();
    expect(await command(owner, { action: "transfer", githubId: outsider.githubId }, outsider)).toBe("conflict");
    const invitation = await invite(owner, outsider);
    const transfer = { action: "transfer", githubId: recipient.githubId } as const;
    expect(await command(owner, transfer, recipient)).toBe("ok");
    const cancelled = (await readWorkspaceAccess(db, owner))!.transfer!;
    expect(await command(owner, { action: "cancel-transfer", id: cancelled.id })).toBe("ok");
    expect(await command(owner, transfer, recipient)).toBe("ok");
    expect(await command(owner, { action: "transfer", githubId: manager.githubId }, manager)).toBe("conflict");
    const pending = (await readWorkspaceAccess(db, recipient))!.transfer!;
    expect((await readWorkspaceAccess(db, manager))?.transfer).toBeNull();
    expect(await listPendingInvites(db, recipient.githubId)).toEqual([]);
    expect(await command(recipient, { action: "accept", id: pending.id })).toBe("denied");
    const accept = { action: "accept-transfer", id: pending.id } as const;
    expect(await command(recipient, accept)).toBe("denied");
    expect(await command({ ...manager, admin: true }, accept)).toBe("denied");
    expect((await readWorkspaceAccess(db, owner))?.role).toBe("owner");
    const admin = { ...recipient, admin: true };
    expect(await command(admin, { ...accept, id: cancelled.id })).toBe("denied");
    expect(await command(admin, accept)).toBe("ok");
    expect(await command(admin, accept)).toBe("denied");
    expect((await readWorkspaceAccess(db, owner))?.role).toBe("manager");
    expect(await readWorkspaceAccess(db, admin)).toMatchObject({ role: "owner", invites: [], transfer: null });
    expect(await command(outsider, { action: "accept", id: invitation.id })).toBe("denied");
  });

  it("rolls back both roles and preserves the offer if auditing the transfer fails", async () => {
    const scope = await connection();
    const owner = await participant(scope, "owner");
    const recipient = { ...await participant(scope, "member"), admin: true };
    expect(await command(owner, { action: "transfer", githubId: recipient.githubId }, recipient)).toBe("ok");
    const pending = (await readWorkspaceAccess(db, recipient))!.transfer!;
    const accept = { action: "accept-transfer", id: pending.id } as const;
    await db.transaction(async tx => {
      await tx.execute(sql`ALTER TABLE workspace_audit ADD CONSTRAINT reject_transfer CHECK (action <> 'accept-transfer') NOT VALID`);
      expect(await applyWorkspaceCommand(tx, recipient, accept)).toEqual({ status: "unavailable" });
      expect((await readWorkspaceAccess(tx, owner))?.role).toBe("owner");
      expect(await readWorkspaceAccess(tx, recipient)).toMatchObject({ role: "member", transfer: pending });
      await tx.execute(sql`ALTER TABLE workspace_audit DROP CONSTRAINT reject_transfer`);
    });
    expect(await command(recipient, accept)).toBe("ok");
  });
});
