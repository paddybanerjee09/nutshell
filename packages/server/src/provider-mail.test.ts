import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import type { SendMailOptions } from "nodemailer";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { loadConfig } from "./config.ts";
import { sendReviewCode } from "./review-mail.ts";
import { sendTaskMail } from "./task-mail.ts";

// Exercise real configuration, rendering, envelope selection and failure handling.
// Intercept both transports before either can open a connection.
const outbound = vi.hoisted(() => ({
  send: vi.fn<(message: SendMailOptions) => Promise<unknown>>(),
  local: vi.fn(() => { throw new Error("Unexpected capture."); }),
}));
vi.mock("nodemailer", () => ({ default: { createTransport: () => ({ sendMail: outbound.send }) } }));
vi.mock("node:https", () => ({ request: outbound.local }));

const email = "reader@example.test";
const task = { email, repositoryId: "8123", taskId: randomUUID(), id: randomUUID(), kind: "assigned" as const };
const secret = () => randomBytes(32).toString("base64url");
const bundled = "C:/Program Files/Git/usr/bin/openssl.exe";
const pem = execFileSync(process.platform === "win32" && existsSync(bundled) ? bundled : "openssl", [
  "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=127.0.0.1",
  "-addext", "subjectAltName=IP:127.0.0.1", "-keyout", "-", "-out", "-",
], { stdio: ["ignore", "pipe", "pipe"], encoding: "utf8", windowsHide: true, timeout: 15_000 });

const env = {
  NUTSHELL_MODE: "live", NUTSHELL_DEPLOYMENT: "local", NUTSHELL_ORIGIN: "https://127.0.0.1:3443",
  NUTSHELL_ACCOUNT_REVIEW: "1", NUTSHELL_LINKED_REVIEW: "1", NUTSHELL_PROVIDER_REVIEW: "1",
  NUTSHELL_REVIEW_CERT: pem.slice(pem.indexOf("-----BEGIN CERTIFICATE-----")),
  DATABASE_URL: "postgresql://isolated@127.0.0.1:55442/nutshell_provider_review", BETTER_AUTH_SECRET: secret(),
  GITHUB_APP_ID: "12345", GITHUB_APP_CLIENT_ID: "Iv1.provider-test", GITHUB_APP_CLIENT_SECRET: secret(),
  GITHUB_APP_WEBHOOK_SECRET: secret(), GITHUB_APP_PRIVATE_KEY: pem.slice(0, pem.indexOf("-----BEGIN CERTIFICATE-----")),
  SMTP_HOST: "smtp.example.test", SMTP_PORT: "587", SMTP_USER: "review", SMTP_PASSWORD: secret(),
  SMTP_FROM: "app@example.test", SMTP_RECIPIENTS: email,
};

function provider() {
  const config = loadConfig(env);
  if (config.mode !== "live" || !config.smtp) throw new Error("Missing provider configuration.");
  return config;
}

beforeEach(() => {
  outbound.send.mockResolvedValue({ response: "250 queued", accepted: [email], rejected: [] });
});

afterEach(() => {
  expect(outbound.local).not.toHaveBeenCalled();
  vi.resetAllMocks();
});

test("requires explicit live linked provider selection, both providers and current loopback TLS", () => {
  const config = provider();
  expect(config.githubApp?.appId).toBe(env.GITHUB_APP_ID);
  expect(config.smtp?.recipients).toEqual([email]);
  expect(config).not.toHaveProperty("reviewMail");
  for (const key of Object.keys(env)) expect(() => loadConfig({ ...env, [key]: undefined })).toThrow();
  for (const invalid of [
    { NUTSHELL_ACCOUNT_REVIEW: "0" }, { NUTSHELL_LINKED_REVIEW: "0" }, { NUTSHELL_PROVIDER_REVIEW: "0" },
    { NUTSHELL_VERIFY: "1" }, { NUTSHELL_MODE: "local-alpha" }, { NUTSHELL_DEPLOYMENT: "hosted" },
    { NUTSHELL_ORIGIN: "https://outside.example.test" }, { NUTSHELL_REVIEW_CERT: "invalid" },
    { GITHUB_APP_PRIVATE_KEY: "invalid" }, { SMTP_PORT: "25" }, { SMTP_RECIPIENTS: "*" },
    { NUTSHELL_REVIEW_CAPTURE_KEY: "" }, { NUTSHELL_REVIEW_CAPTURE_KEY: secret() },
  ]) expect(() => loadConfig({ ...env, ...invalid })).toThrow();
});

test("keeps the provider database separate from capture, hosted and fixture modes", () => {
  for (const target of [
    "127.0.0.1:55440/nutshell_account_review", "127.0.0.1:55441/nutshell_provider_review",
    "127.0.0.1:55442/nutshell_alpha_test", "127.0.0.1:55442/nutshell_provider_review?host=other",
    "outside.example.test:55442/nutshell_provider_review",
  ]) expect(() => loadConfig({ ...env, DATABASE_URL: "postgresql://isolated@" + target })).toThrow();

  const capture = { ...env, NUTSHELL_PROVIDER_REVIEW: undefined, NUTSHELL_REVIEW_CAPTURE_KEY: secret() };
  expect(() => loadConfig(capture)).toThrow();
  const githubOnly = { ...env, NUTSHELL_DEPLOYMENT: "hosted", NUTSHELL_PROVIDER_REVIEW: undefined,
    NUTSHELL_ACCOUNT_REVIEW: undefined, NUTSHELL_LINKED_REVIEW: undefined };
  expect(() => loadConfig(githubOnly)).toThrow(/review database/u);
  // Ambient SMTP credentials cannot silently switch a capture or GitHub-only installation to outbound mail.
  const local = loadConfig({ ...capture, DATABASE_URL: "postgresql://isolated@127.0.0.1:55440/nutshell_account_review" });
  expect(local).toHaveProperty("reviewMail");
  expect(local).not.toHaveProperty("smtp");
  expect(loadConfig({ ...githubOnly, DATABASE_URL: "postgresql://isolated@db.example.test/hosted" })).not.toHaveProperty("smtp");
});

test.each([
  { purpose: undefined, subject: "Your Nutshell sign-in code", intro: "sign in to Nutshell" },
  { purpose: "verify-email" as const, subject: "Verify your email for Nutshell", intro: "account settings" },
])("sends only the intended one-time code template for $subject", async ({ purpose, subject, intro }) => {
  await sendReviewCode(provider().smtp!, email, "935108", purpose);
  expect(outbound.send).toHaveBeenCalledOnce();
  const [message] = outbound.send.mock.calls[0]!;
  expect(message).toMatchObject({ envelope: { from: env.SMTP_FROM, to: [email] }, to: email, subject });
  for (const content of [message.text, message.html]) {
    expect(content).toContain(intro);
    expect(content).toContain("935108");
    expect(content).toContain("5 minutes");
  }
  expect(JSON.stringify(message)).not.toContain(env.SMTP_PASSWORD);
});

test("returns SMTP acceptance separately from capture and preserves task identity and minimal links", async () => {
  const smtp = provider().smtp!;
  const url = env.NUTSHELL_ORIGIN + "/app/repos/8123/workspace?task=" + task.taskId;
  expect(await sendTaskMail(smtp, task)).toBe("accepted");
  const [message] = outbound.send.mock.calls[0]!;
  expect(message).toMatchObject({
    envelope: { from: env.SMTP_FROM, to: [email] }, subject: "Task assigned to you · Nutshell",
    messageId: "<" + task.id + "@example.test>", text: expect.stringContaining(url), html: expect.stringContaining(url),
  });
  expect(await sendTaskMail(smtp, { ...task, kind: "deleted", id: randomUUID() })).toBe("accepted");
  expect(JSON.stringify(outbound.send.mock.calls[1])).not.toContain(task.taskId);
});

test("propagates provider failures without exposing diagnostics or sending to the viewer", async () => {
  const smtp = provider().smtp!;
  outbound.send.mockRejectedValue(new Error("535 " + email + " " + env.SMTP_PASSWORD));
  await expect(sendReviewCode(smtp, email, "935108")).rejects.toThrow(/^SMTP delivery failed\.$/u);
  await expect(sendReviewCode(smtp, email, "935108", "verify-email")).rejects.toThrow(/^SMTP delivery failed\.$/u);
  await expect(sendTaskMail(smtp, task)).rejects.toThrow(/^SMTP delivery failed\.$/u);
  expect(outbound.send).toHaveBeenCalledTimes(3);
});

test("withholds codes and task mail from addresses outside the private recipient list", async () => {
  const smtp = provider().smtp!;
  const outside = "outside@example.test";
  await expect(sendReviewCode(smtp, outside, "935108")).rejects.toThrow(/^Invalid SMTP message\.$/u);
  await expect(sendTaskMail(smtp, { ...task, email: outside })).rejects.toThrow(/^Invalid SMTP message\.$/u);
  expect(outbound.send).not.toHaveBeenCalled();
});
