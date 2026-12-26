import { randomBytes, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import { betterAuth } from "better-auth";
import { eq, sql } from "drizzle-orm";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { accountEmail } from "./account-email.ts";
import { requireLocalDatabaseUrl } from "./config.ts";
import { createEmailAuthOptions } from "./email-auth.ts";
import { bindGitHubProof, hasGitHubProof } from "./github-session-proof.ts";
import { account, accountEmailChallenge as challenge, githubSessionProof, session, user, verification } from "./schema.ts";

const secret = randomBytes(32).toString("base64url");
const send = (email: string) => ({ action: "send-link", email } as const);
const verify = (token: string) => ({ action: "verify-email", token } as const);
const origin = "https://127.0.0.1:3443";
const prefix = origin + "/app/account#verify-address=";
type Actor = { userId: string; sessionId: string };

it("rejects reserved addresses, malformed links and absent authentication before issuing a challenge", async () => {
  const db = drizzle.mock();
  const transaction = vi.spyOn(db, "transaction");
  const deliver = vi.fn();
  const actor = { userId: randomUUID(), sessionId: randomUUID() };
  const email = "reader@example.test";
  for (const command of [send("invalid"), send("github-42@GITHUB.NUTSHELL.INVALID"), verify("bad-token")]) {
    expect(await accountEmail(db, actor, command, secret, origin, deliver)).toBe("invalid");
  }
  expect(await accountEmail(db, { ...actor, sessionId: "" }, send(email), secret, origin, deliver)).toBe("denied");
  expect(await accountEmail(db, actor, send(email), "weak", origin, deliver)).toBe("unavailable");
  expect(await accountEmail(db, actor, send(email), secret, "http://localhost", deliver)).toBe("unavailable");
  expect(transaction).not.toHaveBeenCalled();
  expect(deliver).not.toHaveBeenCalled();
});

describe.skipIf(process.env.NUTSHELL_VERIFY !== "1")("first email verification in PostgreSQL", () => {
  const schema = "account_email_test_" + randomBytes(12).toString("hex");
  let pool: pg.Pool;
  let db: NodePgDatabase;
  let created = false;
  let nextId = 7100;

  beforeAll(async () => {
    const connectionString = requireLocalDatabaseUrl(process.env.TEST_DATABASE_URL, "Verification database", "nutshell_alpha_test");
    pool = new pg.Pool({ connectionString, options: "-c search_path=" + schema, connectionTimeoutMillis: 10_000 });
    await pool.query("CREATE SCHEMA " + schema);
    created = true;
    db = drizzle(pool);
    const migrations = readMigrationFiles({ migrationsFolder: fileURLToPath(new URL("../migrations", import.meta.url)) });
    for (const migration of migrations) await pool.query(migration.sql.join("\n"));
  }, 30_000);

  afterAll(async () => {
    try {
      if (created) await pool.query("DROP SCHEMA " + schema + " CASCADE");
    } finally {
      await pool?.end();
    }
  });

  async function login(userId: string, githubId: string) {
    const actor = { userId, sessionId: randomUUID() };
    await db.insert(session).values({ userId, id: actor.sessionId, token: randomUUID(), expiresAt: new Date(Date.now() + 60_000) });
    expect(await bindGitHubProof(db, actor, githubId)).toBe(true);
    return actor;
  }

  async function member() {
    const githubId = String(nextId++);
    const userId = randomUUID();
    const alias = "github-" + githubId + "@github.nutshell.invalid";
    await db.insert(user).values({ id: userId, email: alias, name: "Member" });
    await db.insert(account).values({ id: randomUUID(), userId, providerId: "github", accountId: githubId,
      accessToken: randomUUID(), refreshToken: randomUUID() });
    return { actor: await login(userId, githubId), githubId, alias };
  }

  async function issue(actor: Actor, email: string) {
    const delivered = vi.fn<(email: string, purpose: "address", link: string) => Promise<void>>().mockResolvedValue(undefined);
    expect(await accountEmail(db, actor, send(email), secret, origin, delivered)).toBe("sent");
    const link = delivered.mock.calls[0]![2];
    expect(delivered).toHaveBeenCalledWith(email.toLowerCase(), "address", expect.stringContaining(prefix));
    const token = link.slice(prefix.length);
    expect(token).toMatch(/^[a-zA-Z0-9_-]{43}$/u);
    return token;
  }

  function check(actor: Actor, token: string) {
    return accountEmail(db, actor, verify(token), secret, origin, vi.fn());
  }

  it("keeps sign-in separate and adds a first address once, without granting GitHub proof to email sessions", async () => {
    const { actor } = await member();
    const email = "owner@example.test";
    let recovery = "";
    const auth = betterAuth(createEmailAuthOptions({ origin, authSecret: secret }, {
      database: drizzleAdapter(db, { provider: "pg", schema: { user, session, account, verification } }),
      async sendLink(_email, purpose, url) { if (purpose === "reset") recovery = url; },
    }));
    function post(path: string, body: object) {
      return auth.handler(new Request(origin + "/api/auth/" + path, {
        method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify(body),
      }));
    }
    const token = await issue(actor, email.toUpperCase());
    const mine = eq(challenge.userId, actor.userId);
    const [record] = await db.select().from(challenge).where(mine);
    expect(record?.digest).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    expect(record!.expiresAt.valueOf() - record!.createdAt.valueOf()).toBe(300_000);
    expect(record!.digest).not.toEqual(token);
    expect(await check(actor, randomBytes(32).toString("base64url"))).toBe("invalid");
    const results = await Promise.all([check(actor, token), check(actor, token)]);
    expect(results.sort()).toEqual(["denied", "ok"]);
    expect(await db.select().from(challenge).where(mine)).toHaveLength(0);
    expect(await accountEmail(db, actor, send("change@example.test"), secret, origin, vi.fn())).toBe("denied");
    expect(await hasGitHubProof(db, actor)).toBe(true);
    const password = randomBytes(28).toString("base64url");
    expect((await post("sign-in/email", { email, password })).ok).toBe(false);
    expect((await post("request-password-reset", { email })).ok).toBe(true);
    const reset = new URL(recovery).pathname.split("/").at(-1);
    expect((await post("reset-password", { token: reset, newPassword: password })).ok).toBe(true);
    expect(await hasGitHubProof(db, actor)).toBe(false);
    expect((await post("sign-in/email", { email, password })).ok).toBe(true);
    const sessions = await db.select().from(session).where(eq(session.userId, actor.userId));
    expect(sessions).toHaveLength(1);
    const current = sessions[0]!;
    expect(current.id).not.toEqual(actor.sessionId);
    expect(await hasGitHubProof(db, { userId: actor.userId, sessionId: current.id })).toBe(false);
  }, 30_000);

  it("binds the link to its original proven session and loses it on logout", async () => {
    const { actor, githubId } = await member();
    const other = await login(actor.userId, githubId);
    const email = "session@example.test";
    const token = await issue(actor, email);
    expect(await check(other, token)).toBe("invalid");
    await db.delete(githubSessionProof).where(eq(githubSessionProof.sessionId, actor.sessionId));
    expect(await check(actor, token)).toBe("denied");
    expect(await accountEmail(db, actor, send(email), secret, origin, vi.fn())).toBe("denied");
    expect(await bindGitHubProof(db, actor, githubId)).toBe(true);
    await db.update(session).set({ expiresAt: new Date(0) }).where(eq(session.id, actor.sessionId));
    expect(await check(actor, token)).toBe("denied");
    await db.delete(session).where(eq(session.id, actor.sessionId));
    expect(await db.select().from(challenge).where(eq(challenge.userId, actor.userId))).toHaveLength(0);
  });

  it("throttles competing sends, rotates and expires links without accepting superseded requests", async () => {
    const { actor } = await member();
    const email = "rotate@example.test";
    const mine = eq(challenge.userId, actor.userId);
    const delivered = vi.fn<(address: string, purpose: "address", link: string) => Promise<void>>().mockResolvedValue(undefined);
    const sends = await Promise.all([email, "other@example.test"].map(address =>
      accountEmail(db, actor, send(address), secret, origin, delivered)));
    expect(sends.sort()).toEqual(["limited", "sent"]);
    expect(delivered).toHaveBeenCalledTimes(1);
    const [target, , original] = delivered.mock.calls[0]!;
    async function age(minutes: number) {
      await db.update(challenge).set({
        createdAt: sql`${challenge.createdAt} - ${minutes} * interval '1 minute'`,
        expiresAt: sql`${challenge.expiresAt} - ${minutes} * interval '1 minute'`,
      }).where(mine);
    }
    await age(2);
    const current = await issue(actor, target);
    expect(await check(actor, original.slice(prefix.length))).toBe("invalid");
    await age(6);
    expect(await check(actor, current)).toBe("invalid");
  });

  it("consumes conflicts without replacing users even when two accounts race to confirm one address", async () => {
    const members = await Promise.all([member(), member()]);
    const email = "competing@example.test";
    const tokens = await Promise.all(members.map(({ actor }) => issue(actor, email)));
    const results = await Promise.all(members.map(({ actor }, i) => check(actor, tokens[i]!)));
    expect([...results].sort()).toEqual(["conflict", "ok"]);
    const loser = results.indexOf("conflict");
    const { actor, alias } = members[loser]!;
    expect(await check(actor, tokens[loser]!)).toBe("invalid");
    expect(await db.select().from(user).where(eq(user.id, actor.userId))).toMatchObject([{ email: alias, emailVerified: false }]);
    expect(await db.select().from(user).where(eq(user.email, email))).toHaveLength(1);
    expect(await hasGitHubProof(db, actor)).toBe(true);
  });

  it("invalidates a link even if delivery fails after capture and refuses unverified real-address changes", async () => {
    const { actor } = await member();
    const email = "capture@example.test";
    let captured = "";
    expect(await accountEmail(db, actor, send(email), secret, origin, async (_address, _purpose, link) => {
      captured = link.slice(prefix.length);
      throw new Error("Acknowledgement lost");
    })).toBe("unavailable");
    expect(captured).toHaveLength(43);
    expect(await check(actor, captured)).toBe("invalid");
    expect(await accountEmail(db, actor, send(email), secret, origin, vi.fn())).toBe("limited");
    await db.update(user).set({ email: "existing@example.test" }).where(eq(user.id, actor.userId));
    expect(await accountEmail(db, actor, send(email), secret, origin, vi.fn())).toBe("denied");
  });
});
