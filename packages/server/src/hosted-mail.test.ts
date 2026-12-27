import { randomBytes, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { eq, sql } from "drizzle-orm";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import type { SendMailOptions } from "nodemailer";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { requireLocalDatabaseUrl } from "./config.ts";
import { hostedOrigin as origin } from "./hosted-policy.ts";
import { MailDeferred } from "./mail-budget.ts";
import { sendAccountLink } from "./review-mail.ts";
import { hostedMailAttempt, user } from "./schema.ts";
import { readSmtpSettings, sendSmtp } from "./smtp.ts";
import { sendTaskMail } from "./task-mail.ts";

const send = vi.hoisted(() => vi.fn<(message: SendMailOptions) => Promise<unknown>>());
vi.mock("nodemailer", () => ({ default: { createTransport: () => ({ sendMail: send }) } }));
const env = {
  NUTSHELL_ORIGIN: origin, SMTP_HOST: "smtp.resend.com", SMTP_PORT: "465", SMTP_USER: "resend",
  SMTP_PASSWORD: randomBytes(32).toString("base64url"), SMTP_FROM: "notifications@mail.nutshelldev.com",
};
const smtp = readSmtpSettings(env, "public");
const email = "verified@example.test";
const task = { id: randomUUID(), email, repositoryId: "184", kind: "assigned" as const, taskId: randomUUID() };
const verifyUrl = () => origin + "/api/auth/verify-email?token=" + randomUUID();

it("requires explicit hosted selection, canonical origin, an invitation list in invited mode and durable quota", async () => {
  expect(() => readSmtpSettings(env)).toThrow("Invalid SMTP settings.");
  expect(() => readSmtpSettings(env, "invited")).toThrow("Invalid SMTP settings.");
  expect(readSmtpSettings(env, "closed").recipients).toEqual([]);
  expect(() => readSmtpSettings({ ...env, NUTSHELL_ORIGIN: origin + ".example.test" }, "public")).toThrow();
  await expect(sendTaskMail(smtp, task)).rejects.toThrow();
  await expect(sendAccountLink(smtp, email, "verify", verifyUrl(), origin)).rejects.toThrow();
  await expect(sendAccountLink(smtp, email, "verify", verifyUrl().replace(origin, "https://untrusted.test"),
    "https://untrusted.test")).rejects.toThrow("Invalid account link.");
  await expect(sendSmtp(smtp, { email, subject: "test", text: "text", html: "html" })).rejects.toThrow();
  expect(send).not.toHaveBeenCalled();
});

describe.skipIf(process.env.NUTSHELL_VERIFY !== "1")("hosted transactional mail in PostgreSQL", () => {
  const schema = "mail_test_" + randomBytes(12).toString("hex");
  let pool: pg.Pool;
  let db: NodePgDatabase;
  let created = false;

  beforeAll(async () => {
    const connectionString = requireLocalDatabaseUrl(process.env.TEST_DATABASE_URL, "Verification database", "nutshell_alpha_test");
    pool = new pg.Pool({ connectionString, options: "-c search_path=" + schema, connectionTimeoutMillis: 10_000 });
    await pool.query("CREATE SCHEMA " + schema);
    created = true;
    db = drizzle(pool);
    const migrations = readMigrationFiles({ migrationsFolder: fileURLToPath(new URL("../migrations", import.meta.url)) });
    for (const migration of migrations) await pool.query(migration.sql.join("\n"));
    await db.insert(user).values({ id: randomUUID(), name: "Participant", email, emailVerified: true });
  }, 30_000);

  afterAll(async () => {
    try {
      if (created) await pool.query("DROP SCHEMA " + schema + " CASCADE");
    } finally { await pool?.end(); }
  });

  beforeEach(async () => {
    await db.delete(hostedMailAttempt);
    send.mockReset().mockImplementation(async message => ({ accepted: [message.to], rejected: [], response: "250 OK" }));
  });

  it("sends 51 distinct hosted verification emails without a static allowlist, then enforces the per-address cap", async () => {
    for (let i = 0; i < 51; i++) await sendAccountLink(smtp, "user" + i + "@example.test", "verify", verifyUrl(), origin, db);
    expect(new Set(send.mock.calls.map(([message]) => message.to)).size).toBe(51);
    for (let i = 0; i < 3; i++) await sendAccountLink(smtp, "user0@example.test", "verify", verifyUrl(), origin, db);
    await expect(sendAccountLink(smtp, "user0@example.test", "verify", verifyUrl(), origin, db)).rejects.toThrow(MailDeferred);
    expect(send).toHaveBeenCalledTimes(54);
  }, 20_000);

  it("keeps existing verified resets and task links usable after closing enrollment and rejects unverified destinations", async () => {
    const closed = readSmtpSettings(env, "closed");
    await sendAccountLink(closed, email, "reset", origin + "/api/auth/reset-password/" + randomUUID(), origin, db);
    await expect(sendAccountLink(closed, "outside@example.test", "verify", verifyUrl(), origin, db)).rejects.toThrow();
    await sendTaskMail(closed, task, db);
    const link = origin + "/app/repos/184/workspace?task=" + task.taskId;
    const [message] = send.mock.calls[1]!;
    expect(message).toMatchObject({ text: expect.stringContaining(link), html: expect.stringContaining(link),
      headers: { "Resend-Idempotency-Key": expect.stringMatching(/^[a-f0-9]{64}$/u) } });
    expect(JSON.stringify(message)).not.toContain("127.0.0.1");
    await db.update(user).set({ emailVerified: false }).where(eq(user.email, email));
    try {
      await expect(sendTaskMail(smtp, { ...task, id: randomUUID() }, db)).rejects.toThrow();
      await expect(sendAccountLink(smtp, email, "reset", origin + "/api/auth/reset-password/" + randomUUID(), origin, db)).rejects.toThrow();
    } finally {
      await db.update(user).set({ emailVerified: true }).where(eq(user.email, email));
    }
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("counts uncertain attempts, keeps the idempotency key and deduplicates accepted events across pool clients", async () => {
    send.mockRejectedValueOnce(new Error("secret SMTP failure " + email));
    await expect(sendTaskMail(smtp, task, db)).rejects.toThrow(/^SMTP delivery failed\.$/u);
    await sendTaskMail(smtp, task, db);
    await sendTaskMail(smtp, task, drizzle(pool));
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[0]![0].headers).toEqual(send.mock.calls[1]![0].headers);
    const attempts = await db.select().from(hostedMailAttempt);
    expect(attempts.map(row => row.outcome).sort()).toEqual(["accepted", "failed"]);
    expect(JSON.stringify(attempts)).not.toMatch(/example\.test|secret SMTP|https:/u);
  });

  it("retries transient auth rejection once and never persists the link", async () => {
    const transient = Object.assign(new Error("private detail"), { responseCode: 451 });
    send.mockRejectedValue(transient);
    const url = verifyUrl();
    await expect(sendAccountLink(smtp, email, "verify", url, origin, db)).rejects.toThrow(/^SMTP delivery failed\.$/u);
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[0]![0].headers).toEqual(send.mock.calls[1]![0].headers);
    const attempts = await db.select().from(hostedMailAttempt);
    expect(attempts).toHaveLength(2);
    expect(JSON.stringify(attempts)).not.toContain(new URL(url).searchParams.get("token"));
  });

  it.each([{ hours: 0, limit: 100, cap: 80 }, { hours: 48, limit: 3000, cap: 2400 }])(
    "serializes competing reservations, preserves auth capacity and recovers when the $limit limit expires", async ({ hours, limit, cap }) => {
      async function reserve(count: number, purpose: string) {
        await db.execute(sql`insert into hosted_mail_attempt (delivery_key, recipient_key, purpose, reserved_at)
          select gen_random_uuid()::text, 'another', ${purpose}, statement_timestamp() - ${hours} * interval '1 hour'
          from generate_series(1, ${count})`);
      }
      await reserve(cap - 1, "task");
      const results = await Promise.allSettled([sendTaskMail(smtp, task, db), sendTaskMail(smtp, { ...task, id: randomUUID() }, db)]);
      expect(results.map(result => result.status).sort()).toEqual(["fulfilled", "rejected"]);
      expect(send).toHaveBeenCalledOnce();
      await reserve(limit - cap - 1, "reset");
      await sendAccountLink(smtp, email, "verify", verifyUrl(), origin, db);
      await expect(sendAccountLink(smtp, email, "verify", verifyUrl(), origin, db)).rejects.toThrow(MailDeferred);
      expect(send).toHaveBeenCalledTimes(2);
      await db.execute(sql`update hosted_mail_attempt set reserved_at = now() - interval '32 days'`);
      await sendTaskMail(smtp, { ...task, id: randomUUID() }, db);
      expect(send).toHaveBeenCalledTimes(3);
    });
});
