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
const send = (email: string) => ({ action: "send-code", email } as const);
const verify = (email: string, code: string) => ({ action: "verify-email", email, code } as const);
type Actor = { userId: string; sessionId: string };

it("rejects reserved addresses, malformed codes and absent authentication before issuing a challenge", async () => {
  const db = drizzle.mock();
  const transaction = vi.spyOn(db, "transaction");
  const deliver = vi.fn();
  const actor = { userId: randomUUID(), sessionId: randomUUID() };
  const email = "reader@example.test";
  for (const command of [send("invalid"), send("github-42@GITHUB.NUTSHELL.INVALID"), verify(email, "12345")]) {
    expect(await accountEmail(db, actor, command, secret, deliver)).toBe("invalid");
  }
  expect(await accountEmail(db, { ...actor, sessionId: "" }, send(email), secret, deliver)).toBe("denied");
  expect(await accountEmail(db, actor, send(email), "weak", deliver)).toBe("unavailable");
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
    let code = "";
    const delivered = vi.fn(async (_address: string, value: string) => { code = value; });
    expect(await accountEmail(db, actor, send(email), secret, delivered)).toBe("sent");
    expect(delivered).toHaveBeenCalledWith(email.toLowerCase(), expect.stringMatching(/^\d{6}$/u));
    return code;
  }

  function check(actor: Actor, email: string, code: string) {
    return accountEmail(db, actor, verify(email, code), secret, vi.fn());
  }

  it("keeps sign-in separate and adds a first address once, without granting GitHub proof to email sessions", async () => {
    const { actor } = await member();
    const email = "owner@example.test";
    const origin = "https://127.0.0.1:3443";
    let otp = "";
    const auth = betterAuth(createEmailAuthOptions({ origin, authSecret: secret }, {
      database: drizzleAdapter(db, { provider: "pg", schema: { user, session, account, verification } }),
      async sendCode(_email, code) { otp = code; },
    }));
    function post(path: string, body: object) {
      return auth.handler(new Request(origin + "/api/auth/" + path, {
        method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify(body),
      }));
    }
    const code = await issue(actor, email.toUpperCase());
    const mine = eq(challenge.userId, actor.userId);
    const [record] = await db.select().from(challenge).where(mine);
    expect(record?.digest).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    expect(record!.expiresAt.valueOf() - record!.createdAt.valueOf()).toBe(300_000);
    expect((await post("sign-in/email-otp", { email, otp: code })).ok).toBe(false);
    expect(await check(actor, "other@example.test", code)).toBe("invalid");
    const results = await Promise.all([check(actor, email, code), check(actor, email, code)]);
    expect(results.sort()).toEqual(["denied", "ok"]);
    expect(await db.select().from(challenge).where(mine)).toHaveLength(0);
    expect(await accountEmail(db, actor, send("change@example.test"), secret, vi.fn())).toBe("denied");
    expect((await post("email-otp/send-verification-otp", { email, type: "sign-in" })).ok).toBe(true);
    expect((await post("sign-in/email-otp", { email, otp })).ok).toBe(true);
    const sessions = await db.select().from(session).where(eq(session.userId, actor.userId));
    expect(sessions).toHaveLength(2);
    const current = sessions.find(row => row.id !== actor.sessionId)!;
    expect(await hasGitHubProof(db, { userId: actor.userId, sessionId: current.id })).toBe(false);
    expect(await hasGitHubProof(db, actor)).toBe(true);
  });

  it("binds the code to its original proven session and loses it on logout", async () => {
    const { actor, githubId } = await member();
    const other = await login(actor.userId, githubId);
    const email = "session@example.test";
    const code = await issue(actor, email);
    expect(await check(other, email, code)).toBe("invalid");
    await db.delete(githubSessionProof).where(eq(githubSessionProof.sessionId, actor.sessionId));
    expect(await check(actor, email, code)).toBe("denied");
    expect(await accountEmail(db, actor, send(email), secret, vi.fn())).toBe("denied");
    expect(await bindGitHubProof(db, actor, githubId)).toBe(true);
    await db.update(session).set({ expiresAt: new Date(0) }).where(eq(session.id, actor.sessionId));
    expect(await check(actor, email, code)).toBe("denied");
    await db.delete(session).where(eq(session.id, actor.sessionId));
    expect(await db.select().from(challenge).where(eq(challenge.userId, actor.userId))).toHaveLength(0);
  });

  it("throttles competing sends, rotates and expires challenges, and caps concurrent guesses", async () => {
    const { actor } = await member();
    const email = "rotate@example.test";
    const mine = eq(challenge.userId, actor.userId);
    const delivered = vi.fn<(address: string, code: string) => Promise<void>>().mockResolvedValue(undefined);
    const sends = await Promise.all([email, "other@example.test"].map(address =>
      accountEmail(db, actor, send(address), secret, delivered)));
    expect(sends.sort()).toEqual(["limited", "sent"]);
    expect(delivered).toHaveBeenCalledTimes(1);
    const [target, original] = delivered.mock.calls[0]!;
    async function age(minutes: number) {
      await db.update(challenge).set({
        createdAt: sql`${challenge.createdAt} - ${minutes} * interval '1 minute'`,
        expiresAt: sql`${challenge.expiresAt} - ${minutes} * interval '1 minute'`,
      }).where(mine);
    }
    await age(2);
    const code = await issue(actor, target);
    expect(await check(actor, target, original)).toBe("invalid");
    expect((await Promise.all([check(actor, target, original), check(actor, target, original)])).sort())
      .toEqual(["invalid", "limited"]);
    expect(await check(actor, target, code)).toBe("limited");
    await age(2);
    const expiring = await issue(actor, target);
    await age(6);
    expect(await check(actor, target, expiring)).toBe("invalid");
  });

  it("consumes conflicts without replacing users even when two accounts race to confirm one address", async () => {
    const members = await Promise.all([member(), member()]);
    const email = "competing@example.test";
    const codes = await Promise.all(members.map(({ actor }) => issue(actor, email)));
    const results = await Promise.all(members.map(({ actor }, i) => check(actor, email, codes[i]!)));
    expect([...results].sort()).toEqual(["conflict", "ok"]);
    const loser = results.indexOf("conflict");
    const { actor, alias } = members[loser]!;
    expect(await check(actor, email, codes[loser]!)).toBe("limited");
    expect(await db.select().from(user).where(eq(user.id, actor.userId))).toMatchObject([{ email: alias, emailVerified: false }]);
    expect(await db.select().from(user).where(eq(user.email, email))).toHaveLength(1);
    expect(await hasGitHubProof(db, actor)).toBe(true);
  });

  it("invalidates a code even if delivery fails after capture and refuses unverified real-address changes", async () => {
    const { actor } = await member();
    const email = "capture@example.test";
    let captured = "";
    expect(await accountEmail(db, actor, send(email), secret, async (_address, code) => {
      captured = code;
      throw new Error("Acknowledgement lost");
    })).toBe("unavailable");
    expect(captured).toMatch(/^\d{6}$/u);
    expect(await check(actor, email, captured)).toBe("limited");
    expect(await accountEmail(db, actor, send(email), secret, vi.fn())).toBe("limited");
    await db.update(user).set({ email: "existing@example.test" }).where(eq(user.id, actor.userId));
    expect(await accountEmail(db, actor, send(email), secret, vi.fn())).toBe("denied");
  });
});
