import { randomBytes, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { expect, test } from "vitest";
import { downloadPageSchema } from "@nutshell/core/personal-download";
import { readAccountDownload, readControls, changeControls, matchesAccountSession } from "./account-controls.ts";
import { requireLocalDatabaseUrl } from "./config.ts";
import { account, githubSessionProof, membership, session, user } from "./schema.ts";

test.skipIf(process.env.NUTSHELL_VERIFY !== "1")("account changes require the current session and do not orphan a workspace", async () => {
  const connectionString = requireLocalDatabaseUrl(process.env.TEST_DATABASE_URL, "Verification database", "nutshell_alpha_test");
  const schema = "account_controls_" + randomBytes(10).toString("hex");
  const client = new pg.Client({ connectionString, options: "-c search_path=" + schema, connectionTimeoutMillis: 10_000 });
  await client.connect();
  const secret = randomBytes(32).toString("base64url");
  try {
    await client.query("CREATE SCHEMA " + schema);
    const migrations = readMigrationFiles({ migrationsFolder: fileURLToPath(new URL("../migrations", import.meta.url)) });
    for (const migration of migrations) await client.query(migration.sql.join("\n"));
    const db = drizzle(client);
    const actor = { userId: randomUUID(), sessionId: randomUUID() };
    const other = { ...actor, sessionId: randomUUID() };
    const outsider = { userId: randomUUID(), sessionId: randomUUID() };
    const githubId = "55070251";
    const accountRowId = randomUUID();
    const token = randomUUID();
    const expiresAt = new Date(Date.now() + 300_000);
    const unlink = { action: "unlink" as const, githubId, leaveCount: 1 };
    const read = () => readControls(db, actor, secret, true);
    await db.insert(user).values([
      { id: actor.userId, name: "Review", email: "github-" + githubId + "@github.nutshell.invalid" },
      { id: outsider.userId, name: "Elsewhere", email: outsider.userId + "@example.test", emailVerified: true },
    ]);
    for (const { userId, sessionId } of [actor, other, outsider]) {
      await db.insert(session).values({ id: sessionId, userId, expiresAt, token: sessionId === actor.sessionId ? token : randomUUID(),
        userAgent: "Private device name Firefox/100", ipAddress: "192.0.2.1" });
    }
    await db.insert(account).values({ id: accountRowId, providerId: "github", userId: actor.userId, accountId: githubId,
      accessToken: "local", refreshToken: "local" });
    expect(await read()).toMatchObject({ linked: true, githubId: null, unlinkBlock: "sign-in", leaveCount: 0 });
    const download = () => readAccountDownload(db, actor, true);
    const beforeProof = downloadPageSchema.parse(await download());
    expect(beforeProof).toMatchObject({ kind: "account", records: [{ email: null, githubLinked: true, githubId: null }] });
    expect(JSON.stringify(beforeProof)).not.toContain(githubId);
    await db.insert(githubSessionProof).values({ sessionId: actor.sessionId, accountRowId, githubId });
    const profile = await read();
    const currentRef = profile!.sessions[0]!.ref;
    const file = downloadPageSchema.parse(await download());
    expect(file).toMatchObject({ kind: "account", records: [{ name: "Review", email: null, githubId, sessionsTruncated: false,
      sessions: [{ current: true, browser: "Firefox" }, { current: false }] }] });
    for (const value of [currentRef, actor.userId, actor.sessionId, token, outsider.userId, "Private device", "192.0.2.1", "github.nutshell.invalid"]) {
      expect(JSON.stringify(file)).not.toContain(value);
    }
    expect(matchesAccountSession(secret, actor, currentRef)).toBe(true);
    for (const stale of [other, outsider]) expect(matchesAccountSession(secret, stale, currentRef)).toBe(false);
    expect(matchesAccountSession(secret, actor, null)).toBe(false);
    expect(profile).toMatchObject({ email: null, githubId, unlinkBlock: "email", sessions: [
      { current: true, browser: "Firefox" }, { current: false },
    ] });
    for (const value of [actor.sessionId, actor.userId, token, "Private device", "192.0.2.1", "github.nutshell.invalid"]) {
      expect(JSON.stringify(profile)).not.toContain(value);
    }
    expect(await changeControls(db, actor, secret, { ...unlink, leaveCount: 0 })).toBe("denied");
    expect(await changeControls(db, actor, secret, { action: "profile", name: "Studio", timeZone: "America/Toronto" })).toBe("ok");
    expect(await read()).toMatchObject({ name: "Studio", timeZone: "America/Toronto" });
    const revoke = { action: "revoke-session" as const, ref: profile!.sessions[1]!.ref };
    expect(await changeControls(db, actor, secret, { ...revoke, ref: profile!.sessions[0]!.ref })).toBe("denied");
    expect(await changeControls(db, outsider, secret, revoke)).toBe("denied");
    expect(await changeControls(db, actor, secret, revoke)).toBe("ok");
    expect(await readControls(db, other, secret, true)).toBeNull();
    expect(await readAccountDownload(db, other, true)).toBeNull();
    expect(await readAccountDownload(db, { ...actor, sessionId: outsider.sessionId }, true)).toBeNull();
    await client.query("UPDATE auth_user SET email=$1, email_verified=true WHERE id=$2", [actor.userId + "@example.test", actor.userId]);
    await client.query("INSERT INTO provider_installation(id) VALUES(55070121)");
    await client.query("INSERT INTO repository(id, installation_id, name, description) VALUES(55070122,55070121,'test/review','')");
    await client.query("INSERT INTO github_repository_association(repository_id, owner_id, repository_node_id) VALUES(55070122,55070202,'R_controlled')");
    await db.insert(membership).values({ userId: actor.userId, githubId, repositoryId: 55070122, role: "owner" });
    expect(await read()).toMatchObject({ unlinkBlock: "owner" });
    expect(await changeControls(db, actor, secret, unlink)).toBe("denied");
    await client.query("UPDATE repository_membership SET role='member' WHERE repository_id=55070122");
    await db.insert(membership).values({ userId: outsider.userId, githubId: "55070252", repositoryId: 55070122, role: "owner" });
    await db.insert(session).values({ id: other.sessionId, userId: actor.userId, token: randomUUID(), expiresAt });
    expect(await changeControls(db, other, secret, unlink)).toBe("denied");
    expect(await read()).toMatchObject({ passwordSet: false, googleLinked: false, unlinkBlock: "method" });
    expect(await changeControls(db, actor, secret, unlink)).toBe("denied");
    await db.insert(account).values({ id: randomUUID(), providerId: "google", userId: actor.userId, accountId: "123456789" });
    expect(await read()).toMatchObject({ googleLinked: true, unlinkBlock: "method" });
    expect(await readControls(db, actor, secret, true, true)).toMatchObject({ googleLinked: true, unlinkBlock: null });
    expect(await changeControls(db, actor, secret, unlink)).toBe("denied");
    await db.insert(account).values({ id: randomUUID(), providerId: "credential", userId: actor.userId,
      accountId: actor.userId, password: "test-hash" });
    const methods = await read();
    expect(methods).toMatchObject({ passwordSet: true, googleLinked: true, unlinkBlock: null });
    expect(JSON.stringify(methods)).not.toMatch(/test-hash|123456789/u);
    expect(await changeControls(db, actor, secret, { ...unlink, leaveCount: 0 })).toBe("denied");
    expect(await changeControls(db, actor, secret, unlink)).toBe("ok");
    expect(await read()).toMatchObject({ linked: false, leaveCount: 0, sessions: [{ current: true }] });
    expect(await readControls(db, other, secret, true)).toBeNull();
    expect(await readControls(db, outsider, secret, true)).not.toBeNull();
    expect((await client.query("SELECT active FROM repository_membership WHERE user_id=$1", [actor.userId])).rows).toEqual([{ active: false }]);
    expect((await client.query("SELECT action FROM workspace_audit WHERE actor_github_id=$1", [githubId])).rows).toEqual([{ action: "remove" }]);
    expect((await client.query("SELECT session_id FROM github_session_proof WHERE session_id=$1", [actor.sessionId])).rows).toEqual([]);
  } finally {
    try {
      await client.query("DROP SCHEMA IF EXISTS " + schema + " CASCADE");
    } finally {
      await client.end();
    }
  }
}, 30_000);
