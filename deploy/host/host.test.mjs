import { generateKeyPairSync, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { URL } from "node:url";
import { parseEnv } from "node:util";
import { describe, expect, it } from "vitest";
import { loadConfig } from "@nutshell/server/config";
import { edge } from "./edge.mjs";
import { databaseUrl, serialize, validate } from "./settings.mjs";

const read = name => readFileSync(new URL(name, import.meta.url), "utf8");
const template = parseEnv(read("hosted.env.example"));
const key = generateKeyPairSync("rsa", { modulusLength: 2048 })
  .privateKey.export({ type: "pkcs8", format: "pem" }).trim().replaceAll("\n", "\\n");
const secret = () => randomBytes(36).toString("base64url");
const migrate = { DATABASE_URL: databaseUrl("nutshell_migrate", secret()) };
const settings = {
  ...template,
  NUTSHELL_OWNER_GITHUB_ID: "12345",
  GITHUB_APP_ID: "12345",
  GITHUB_APP_CLIENT_ID: "Iv1." + secret(),
  GITHUB_APP_CLIENT_SECRET: secret(),
  GITHUB_APP_PRIVATE_KEY: key,
  GITHUB_APP_WEBHOOK_SECRET: secret(),
  DATABASE_URL: databaseUrl("nutshell_app", "a:$@/+#?%" + secret()),
  BETTER_AUTH_SECRET: secret(),
  SMTP_PASSWORD: "re_" + secret(),
  SMTP_RECIPIENTS: "owner@example.com",
};
delete settings.GOOGLE_CLIENT_ID;
delete settings.GOOGLE_CLIENT_SECRET;

describe("root-only hosted settings", () => {
  it("round-trips PEM, independent credentials and encoded database passwords through the app", () => {
    expect(() => validate(template, migrate)).toThrow();
    const env = parseEnv(serialize(settings));
    validate(env, migrate);
    expect(env.DATABASE_URL).toContain("%3A%24%40%2F%2B%23%3F%25");
    expect(loadConfig(env)).toMatchObject({ mode: "live", deployment: "hosted", origin: "https://nutshelldev.com" });
    expect(env.NUTSHELL_ENROLLMENT).toBe("closed");
    expect(serialize(env)).not.toContain("nutshell_migrate");
  });

  it("rejects permission escalation, malformed settings, reuse and environment injection", () => {
    for (const change of [
      migrate, { GITHUB_APP_PRIVATE_KEY: "" }, { NUTSHELL_ACCOUNT_REVIEW: "1" }, { NODE_OPTIONS: "--inspect" },
      { NUTSHELL_OWNER_GITHUB_ID: "9007199254740992" }, { NUTSHELL_ENROLLMENT: "open" },
      { NUTSHELL_ORIGIN: "https://example.com" }, { SMTP_HOST: "example.com" }, { SMTP_RECIPIENTS: "a@example.com,A@example.com" },
      { GOOGLE_CLIENT_SECRET: secret() }, { GITHUB_APP_CLIENT_SECRET: settings.BETTER_AUTH_SECRET },
      { GITHUB_APP_WEBHOOK_SECRET: secret() + "'\nKEY=value" },
    ]) {
      expect(() => validate({ ...settings, ...change }, migrate)).toThrow();
    }
  });
});

describe("edge policy", () => {
  it("defaults invalid or missing operator addresses to failure", () => {
    for (const address of [undefined, "", "*", "0.0.0.0/0", "10.0.0.1 10.0.0.2", "fe80::1%eth0", "1.1.1.1\n}"]) {
      expect(() => edge("restricted", address)).toThrow();
    }
    expect(() => edge("test")).toThrow();
    expect(edge("maintenance")).not.toContain("reverse_proxy");
    expect(edge("maintenance")).toContain("503");
  });

  it("selects private or automatic TLS, redirects www and limits access to peer or signed ingress", () => {
    const rehearsal = edge("private");
    expect(rehearsal.match(/bind 127\.0\.0\.1/g)).toHaveLength(2);
    expect(rehearsal.match(/tls internal/g)).toHaveLength(2);
    expect(rehearsal).toContain("auto_https disable_redirects");
    const restricted = edge("restricted", "2001:db8::1");
    expect(restricted).toContain("@operator remote_ip 2001:db8::1 127.0.0.1 ::1");
    expect(restricted).toContain("method POST");
    expect(restricted).toContain("rewrite * /api/github/webhook");
    expect(restricted).toContain("respond 403");
    expect(restricted).toContain("respond @diagnostics 404");
    expect(restricted).toContain("header_up Host nutshelldev.com");
    expect(restricted).not.toContain("tls internal");
    expect(edge("public")).toContain("redir https://nutshelldev.com{uri} 308");
  });
});

it("keeps web and worker restartable, bounded and separate from the build and migration account", () => {
  for (const name of ["web", "worker"]) {
    const unit = read(`nutshell-${name}.service`);
    expect(unit).toContain("User=nutshell\n");
    expect(unit).toContain("WorkingDirectory=/opt/nutshell/current");
    expect(unit).toContain("After=network-online.target postgresql@18-main.service");
    expect(unit).toContain("Restart=always");
    expect(unit).toContain("TimeoutStopSec=150");
    expect(unit).toContain("LogRateLimitBurst=");
    expect(unit).toContain("EnvironmentFile=/etc/nutshell/runtime.env");
    expect(unit).not.toMatch(/migration\.env|pnpm review|nutshell-build/u);
    expect(unit).toContain(name === "web" ? "next start --hostname 127.0.0.1 --port 3000" : "node apps/worker/src/main.ts");
  }
});
