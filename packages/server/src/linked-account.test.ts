import { randomBytes, randomUUID } from "node:crypto";
import { symmetricDecrypt } from "better-auth/crypto";
import { eq } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { requireLocalDatabaseUrl } from "./config.ts";
import { confirmGitHubIdentity } from "./linked-account.ts";
import { account, session, user } from "./schema.ts";

const key = randomBytes(32).toString("base64url");
function identity(githubId: string, login = "controlled-user") {
  return { githubId, login, tokens: {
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
    for (const table of ["auth_user", "auth_account", "auth_session"]) {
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

  async function emailActor() {
    const actor = { userId: randomUUID(), sessionId: randomUUID() };
    await db.insert(user).values({ id: actor.userId, name: "Member", email: actor.userId + "@example.test", emailVerified: true });
    await db.insert(session).values({ id: actor.sessionId, userId: actor.userId, token: randomUUID(), expiresAt: new Date(Date.now() + 60_000) });
    return actor;
  }

  it("links once, encrypts reauthorized tokens, and refuses both transfers and replacement", async () => {
    const owner = await emailActor();
    const ready = { status: "ready", userId: owner.userId };
    expect(await confirmGitHubIdentity(db, owner, identity("128"), key)).toEqual(ready);
    const current = identity("128", "new-handle");
    expect(await confirmGitHubIdentity(db, owner, current, key)).toEqual(ready);
    expect(await confirmGitHubIdentity(db, await emailActor(), identity("128"), key)).toEqual({ status: "conflict" });
    expect(await confirmGitHubIdentity(db, owner, identity("129"), key)).toEqual({ status: "conflict" });
    const rows = await db.select().from(account).where(eq(account.userId, owner.userId));
    expect(rows).toHaveLength(1);
    const stored = rows[0]!;
    expect(stored).toMatchObject({ accountId: "128", providerId: "github", accessTokenExpiresAt: current.tokens.accessTokenExpiresAt,
      refreshTokenExpiresAt: current.tokens.refreshTokenExpiresAt });
    expect(await symmetricDecrypt({ key, data: stored.accessToken! })).toBe(current.tokens.accessToken);
    expect(await symmetricDecrypt({ key, data: stored.refreshToken! })).toBe(current.tokens.refreshToken);
    expect(await confirmGitHubIdentity(db, null, identity("128", "renamed"), key)).toEqual(ready);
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
