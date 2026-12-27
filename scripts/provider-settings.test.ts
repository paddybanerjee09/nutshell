import { generateKeyPairSync, randomBytes } from "node:crypto";
import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, expect, it, vi } from "vitest";
import { verifySmtp } from "@nutshell/server/smtp";
import { verifyGitHubApp } from "./github-registration.ts";
import { checkedProviders, providerGoogle, readProvider, saveProvider } from "./provider-settings.ts";

vi.mock("./github-registration.ts", () => ({ verifyGitHubApp: vi.fn() }));
vi.mock("@nutshell/server/smtp", async original => ({
  ...await original<typeof import("@nutshell/server/smtp")>(), verifySmtp: vi.fn(),
}));

const client = {
  GOOGLE_CLIENT_ID: "local-test.apps.googleusercontent.com",
  GOOGLE_CLIENT_SECRET: randomBytes(24).toString("base64url"),
};

beforeEach(() => {
  const temporary = mkdtempDisposableSync(join(tmpdir(), "nutshell-google-"));
  const cwd = vi.spyOn(process, "cwd").mockReturnValue(temporary.path);
  return () => {
    cwd.mockRestore();
    temporary.remove();
  };
});

it("uses only a complete Google pair from the environment when the setup page is unused", () => {
  expect(providerGoogle({})).toBeUndefined();
  expect(() => providerGoogle({ GOOGLE_CLIENT_ID: client.GOOGLE_CLIENT_ID })).toThrow();
  expect(() => providerGoogle({ GOOGLE_CLIENT_SECRET: client.GOOGLE_CLIENT_SECRET })).toThrow();
  expect(providerGoogle({ ...client, OTHER: "ignored" })).toEqual(client);
  expect(readProvider("google")).toBeUndefined();
});

it("keeps the saved client intact across restarts, shell overrides and repeated submissions", () => {
  expect(() => saveProvider("google", { ...client, GOOGLE_CLIENT_ID: "unrelated.example" })).toThrow();
  expect(() => saveProvider("google", { ...client, OTHER: "unexpected" })).toThrow();
  expect(readProvider("google")).toBeUndefined();
  saveProvider("google", client);
  const other = { ...client, GOOGLE_CLIENT_SECRET: randomBytes(24).toString("base64url") };
  expect(() => saveProvider("google", other)).toThrow();
  expect(providerGoogle(other)).toEqual(client);
  expect(providerGoogle({ GOOGLE_CLIENT_ID: "wrong" })).toEqual(client);
  expect(readProvider("google")).toEqual(client);
});

it("includes the saved Google client in startup only after both provider checks pass", async () => {
  saveProvider("google", client);
  await expect(checkedProviders()).rejects.toThrow("Complete private provider setup first.");
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  saveProvider("github", {
    GITHUB_APP_ID: "173", GITHUB_APP_CLIENT_ID: "Iv1.synthetic", GITHUB_APP_CLIENT_SECRET: "synthetic-client-secret",
    GITHUB_APP_OWNER: "User:600", GITHUB_APP_WEBHOOK_SECRET: randomBytes(32).toString("base64url"),
    GITHUB_APP_PRIVATE_KEY: privateKey.export({ format: "pem", type: "pkcs1" }).toString(),
  });
  saveProvider("smtp", {
    SMTP_HOST: "mail.example.test", SMTP_PORT: "465", SMTP_USER: "sender", SMTP_PASSWORD: "synthetic-only",
    SMTP_FROM: "sender@example.test", SMTP_RECIPIENTS: "person@example.test",
  });
  vi.mocked(verifyGitHubApp).mockRejectedValueOnce(new Error("GitHub failed"));
  await expect(checkedProviders()).rejects.toThrow("GitHub failed");
  expect(verifySmtp).not.toHaveBeenCalled();
  vi.mocked(verifySmtp).mockRejectedValueOnce(new Error("SMTP failed"));
  await expect(checkedProviders()).rejects.toThrow("SMTP failed");
  const settings = await checkedProviders();
  expect(settings).toMatchObject({ ...client, GITHUB_APP_ID: "173", SMTP_HOST: "mail.example.test",
    NUTSHELL_LINKED_REVIEW: "1", NUTSHELL_PROVIDER_REVIEW: "1" });
  expect(settings).not.toHaveProperty("GITHUB_APP_OWNER");
});
