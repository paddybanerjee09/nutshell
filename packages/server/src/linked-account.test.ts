import { randomBytes, randomUUID } from "node:crypto";
import { symmetricDecrypt } from "better-auth/crypto";
import { eq } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { requireLocalDatabaseUrl } from "./config.ts";
import { bindGitHubProof, hasGitHubProof } from "./github-session-proof.ts";
import { confirmGitHubIdentity } from "./linked-account.ts";
import { account, session, user } from "./schema.ts";

const key = randomBytes(32).toString("base64url");
function identity(githubId: string, login = "controlled-user") {
  return { githubId, login, expectedAccountRowId: null, tokens: {
    accessToken: "ghu_" + randomUUID(), refreshToken: "ghr_" + randomUUID(),
    accessTokenExpiresAt: new Date(Date.now() + 3_600_000), refreshTokenExpiresAt: new Date(Date.now() + 7_200_000),
    tokenType: "bearer" as const, scopes: [],
  } };
}

it("rejects unusable GitHub identities and token pairs before any database write", async () => {
  const db = drizzle.mock();
  const transaction = vi.spyOn(db, "transaction");
  const { tokens } = identity("100");
  for (const bad of [
    identity("001"), identity("1e3"), identity("9007199254740992"), identity("100", "malformed login"),
    { ...identity("100"), tokens: { ...tokens, refreshToken: tokens.accessToken } },
    { ...identity("100"), tokens: { ...tokens, accessTokenExpiresAt: new Date(0) } },
    { ...identity("100"), tokens: { ...tokens, refreshTokenExpiresAt: tokens.accessTokenExpiresAt } },
  ]) {
    expect(await confirmGitHubIdentity(db, null, bad, key)).toEqual({ status: "unavailable" });
  }
  expect(transaction).not.toHaveBeenCalled();
});

describe.skipIf(process.env.NUTSHELL_VERIFY !== "1")("confirmed GitHub bindings in PostgreSQL", () => {
  const schema = "link_test_" + randomBytes(12).toString("hex");
  let pool: pg.Pool;
  let db: NodePgDatabase;
  let created = false;

  beforeAll(async () => {
    const connectionString = requireLocalDatabaseUrl(process.env.TEST_DATABASE_URL, "Verification database", "nutshell_alpha_test");
    // Copy the migrated columns and unique indexes, never fixture identities or session data.
    pool = new pg.Pool({ connectionString, options: "-c search_path=" + schema, connectionTimeoutMillis: 10_000 });
    await pool.query("CREATE SCHEMA " + schema);
    created = true;
    for (const table of ["auth_user", "auth_account", "auth_session", "github_session_proof"]) {
      await pool.query("CREATE TABLE " + table + " (LIKE public." + table + " INCLUDING ALL)");
    }
    db = drizzle(pool);
  }, 20_000);

  afterAll(async () => {
    try {
      if (created) await pool.query("DROP SCHEMA " + schema + " CASCADE");
    } finally {
      await pool?.end();
    }
  });

  async function newSession(userId: string) {
    const actor = { userId, sessionId: randomUUID() };
    await db.insert(session).values({ id: actor.sessionId, userId: actor.userId, token: randomUUID(), expiresAt: new Date(Date.now() + 60_000) });
    return actor;
  }

  async function emailActor() {
    const userId = randomUUID();
    await db.insert(user).values({ id: userId, name: "Member", email: userId + "@example.test", emailVerified: true });
    return newSession(userId);
  }

  it("links once, encrypts reauthorized tokens, and refuses both transfers and replacement", async () => {
    const owner = await emailActor();
    const ready = await confirmGitHubIdentity(db, owner, identity("128"), key);
    if (ready.status !== "ready") throw new Error("Missing confirmed GitHub link.");
    expect(ready.userId).toBe(owner.userId);
    const current = { ...identity("128", "new-handle"), expectedAccountRowId: ready.accountRowId };
    expect(await confirmGitHubIdentity(db, owner, current, key)).toEqual(ready);
    expect(await confirmGitHubIdentity(db, await emailActor(), identity("128"), key)).toEqual({ status: "conflict" });
    expect(await confirmGitHubIdentity(db, owner, identity("129"), key)).toEqual({ status: "conflict" });
    const rows = await db.select().from(account).where(eq(account.userId, owner.userId));
    expect(rows).toHaveLength(1);
    const stored = rows[0]!;
    expect(stored).toMatchObject({ id: ready.accountRowId, accountId: "128", providerId: "github", accessTokenExpiresAt: current.tokens.accessTokenExpiresAt,
      refreshTokenExpiresAt: current.tokens.refreshTokenExpiresAt });
    expect(await symmetricDecrypt({ key, data: stored.accessToken! })).toBe(current.tokens.accessToken);
    expect(await symmetricDecrypt({ key, data: stored.refreshToken! })).toBe(current.tokens.refreshToken);
    expect(await confirmGitHubIdentity(db, null, identity("128", "renamed"), key)).toEqual(ready);
  });

  it("rejects changes between preview, provider verification and proof even after relinking the same ID", async () => {
    const actor = await emailActor();
    const githubId = "315";
    const first = await confirmGitHubIdentity(db, actor, identity(githubId), key);
    if (first.status !== "ready") throw new Error("Missing initial GitHub link.");
    const pending = { ...identity(githubId), expectedAccountRowId: first.accountRowId };
    const unavailable = { status: "unavailable" };
    expect(await confirmGitHubIdentity(db, actor, identity(githubId), key)).toEqual(unavailable);
    await db.delete(account).where(eq(account.id, first.accountRowId));
    expect(await confirmGitHubIdentity(db, actor, pending, key)).toEqual(unavailable);
    const fresh = identity(githubId);
    const second = await confirmGitHubIdentity(db, actor, fresh, key);
    if (second.status !== "ready") throw new Error("Missing replacement GitHub link.");
    expect(second.accountRowId).not.toBe(first.accountRowId);
    expect(await confirmGitHubIdentity(db, actor, pending, key)).toEqual(unavailable);
    const [stored] = await db.select().from(account).where(eq(account.id, second.accountRowId));
    expect(await symmetricDecrypt({ key, data: stored!.accessToken! })).toBe(fresh.tokens.accessToken);
    const next = await newSession(actor.userId);
    expect(await bindGitHubProof(db, next, githubId, { previous: actor, accountRowId: first.accountRowId })).toBe(false);
    expect(await hasGitHubProof(db, next)).toBe(false);
    expect(await bindGitHubProof(db, next, githubId, { previous: actor, accountRowId: second.accountRowId })).toBe(true);
  });

  it("never grants proof from a revoked session or consumes the same initiating session twice", async () => {
    const previous = await emailActor();
    const githubId = "316";
    const confirmed = await confirmGitHubIdentity(db, previous, identity(githubId), key);
    if (confirmed.status !== "ready") throw new Error("Missing confirmed GitHub link.");
    const { accountRowId } = confirmed;
    await db.delete(session).where(eq(session.id, previous.sessionId));
    const next = await newSession(previous.userId);
    expect(await bindGitHubProof(db, next, githubId, { previous, accountRowId })).toBe(false);
    expect(await hasGitHubProof(db, next)).toBe(false);

    const current = await newSession(previous.userId);
    const rotation = { previous: current, accountRowId };
    const successors = [next, await newSession(previous.userId)];
    const granted = await Promise.all(successors.map(actor => bindGitHubProof(db, actor, githubId, rotation)));
    expect(granted.filter(Boolean)).toHaveLength(1);
    expect(await Promise.all(successors.map(actor => hasGitHubProof(db, actor)))).toEqual(granted);
    expect(await db.select().from(session).where(eq(session.id, current.sessionId))).toHaveLength(0);
  });

  it("guards hosted GitHub creation under the identity lock without rejecting existing users or explicit linking", async () => {
    const closed = { mode: "closed", ownerGitHubId: "800" } as const;
    const invited = { mode: "invited", ownerGitHubId: "800" } as const;
    const candidate = identity("801", "800"); // A matching display handle never authorizes enrollment.
    expect(await confirmGitHubIdentity(db, null, candidate, key, closed)).toEqual({ status: "unavailable" });
    expect(await confirmGitHubIdentity(db, null, candidate, key, invited)).toEqual({ status: "unavailable" });
    expect(await db.select().from(user).where(eq(user.email, "github-801@github.nutshell.invalid"))).toHaveLength(0);
    expect(await db.select().from(account).where(eq(account.accountId, "801"))).toHaveLength(0);
    const owner = await confirmGitHubIdentity(db, null, identity("800"), key, closed);
    expect(owner.status).toBe("ready");
    const newcomer = await confirmGitHubIdentity(db, null, candidate, key, { mode: "public" });
    expect(newcomer.status).toBe("ready");
    expect(await confirmGitHubIdentity(db, null, candidate, key, closed)).toEqual(newcomer);
    const verified = await emailActor();
    expect(await confirmGitHubIdentity(db, verified, identity("802"), key, invited))
      .toMatchObject({ status: "ready", userId: verified.userId });
    expect(await confirmGitHubIdentity(db, null, identity("803"), key, { mode: "closed" })).toEqual({ status: "unavailable" });
  });

  it("uses stable IDs even across handle changes and refuses a reserved alias collision", async () => {
    const first = await confirmGitHubIdentity(db, null, identity("210"), key);
    if (first.status !== "ready") throw new Error("Missing first GitHub account.");
    expect(await db.select().from(user).where(eq(user.id, first.userId))).toMatchObject([
      { name: "controlled-user", email: "github-210@github.nutshell.invalid", emailVerified: false },
    ]);
    expect(await db.select().from(session).where(eq(session.userId, first.userId))).toHaveLength(0);
    expect(await confirmGitHubIdentity(db, null, identity("210", "new-handle"), key)).toEqual(first);
    const second = await confirmGitHubIdentity(db, null, identity("211"), key);
    expect(second.status).toBe("ready");
    expect(second).not.toEqual(first);
    await db.insert(user).values({ id: randomUUID(), name: "Existing", email: "github-212@github.nutshell.invalid" });
    expect(await confirmGitHubIdentity(db, null, identity("212"), key)).toEqual({ status: "conflict" });
    expect(await db.select().from(account).where(eq(account.accountId, "212"))).toHaveLength(0);
  });

  it("requires the caller's own current session at confirmation", async () => {
    const actor = await emailActor();
    const candidate = identity("314");
    expect(await confirmGitHubIdentity(db, { ...actor, sessionId: (await emailActor()).sessionId }, candidate, key))
      .toEqual({ status: "unavailable" });
    await db.update(session).set({ expiresAt: new Date(0) }).where(eq(session.id, actor.sessionId));
    expect(await confirmGitHubIdentity(db, actor, candidate, key)).toEqual({ status: "unavailable" });
    await db.delete(session).where(eq(session.id, actor.sessionId));
    expect(await confirmGitHubIdentity(db, actor, candidate, key)).toEqual({ status: "unavailable" });
    expect(await db.select().from(account).where(eq(account.userId, actor.userId))).toHaveLength(0);
  });

  it("serializes competing claims by both GitHub ID and local user", async () => {
    const actors = await Promise.all([emailActor(), emailActor()]);
    const claims = await Promise.all(actors.map(actor => confirmGitHubIdentity(db, actor, identity("401"), key)));
    expect(claims.map(result => result.status).sort()).toEqual(["conflict", "ready"]);
    const owner = await emailActor();
    const links = await Promise.all(["402", "403"].map(id => confirmGitHubIdentity(db, owner, identity(id), key)));
    expect(links.map(result => result.status).sort()).toEqual(["conflict", "ready"]);
    const signIns = await Promise.all(["old-handle", "new-handle"].map(login => confirmGitHubIdentity(db, null, identity("404", login), key)));
    expect(signIns[0]?.status).toBe("ready");
    expect(signIns[0]).toEqual(signIns[1]);
  });
});
