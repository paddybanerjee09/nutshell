import { randomUUID } from "node:crypto";
import { existsSync, linkSync, lstatSync, mkdirSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { readGoogleSettings } from "@nutshell/server/config";
import { readSmtpSettings, verifySmtp } from "@nutshell/server/smtp";
import { readGitHubAppSettings } from "../packages/server/src/github-app-settings.ts";
import { verifyGitHubApp } from "./github-registration.ts";

export const providerFields = {
  google: ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"],
  github: ["GITHUB_APP_ID", "GITHUB_APP_CLIENT_ID", "GITHUB_APP_CLIENT_SECRET", "GITHUB_APP_PRIVATE_KEY", "GITHUB_APP_WEBHOOK_SECRET"],
  smtp: ["SMTP_HOST", "SMTP_PORT", "SMTP_USER", "SMTP_PASSWORD", "SMTP_FROM", "SMTP_RECIPIENTS"],
} as const;
type Provider = keyof typeof providerFields;

export function providerDirectory() {
  const local = resolve(".local");
  const directory = join(local, "provider-review");
  for (const path of [local, directory]) {
    if (!existsSync(path)) mkdirSync(path, { mode: 0o700 });
    if (!lstatSync(path).isDirectory() || relative(realpathSync.native(path), path)) throw new Error("Invalid private directory.");
  }
  return directory;
}

function validate(provider: Provider, data: unknown) {
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("Invalid provider settings.");
  const keys = provider === "github" && Object.hasOwn(data, "GITHUB_APP_OWNER")
    ? [...providerFields.github, "GITHUB_APP_OWNER"] : providerFields[provider];
  if (Object.keys(data).length !== keys.length ||
    !keys.every(key => Object.hasOwn(data, key) && typeof Reflect.get(data, key) === "string")) throw new Error("Invalid provider settings.");
  const settings = data as Record<string, string>;
  if (provider === "smtp") readSmtpSettings(settings);
  else if (provider === "google") readGoogleSettings(settings);
  else {
    if (settings.GITHUB_APP_OWNER !== undefined && !/^(?:Organization|User):[1-9]\d{0,15}$/u.test(settings.GITHUB_APP_OWNER)) {
      throw new Error("Invalid GitHub App owner.");
    }
    readGitHubAppSettings(settings);
  }
  return settings;
}

export function readProvider(provider: Provider) {
  const file = join(providerDirectory(), provider + ".json");
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return undefined;
  if (!stat.isFile() || stat.size > 65536 || stat.nlink !== 1) throw new Error("Invalid provider file.");
  return validate(provider, JSON.parse(readFileSync(file, "utf8")));
}

export function saveProvider(provider: Provider, data: Record<string, string>) {
  const directory = providerDirectory();
  const temporary = join(directory, "." + randomUUID() + ".tmp");
  writeFileSync(temporary, JSON.stringify(validate(provider, data)), { flag: "wx", mode: 0o600 });
  try {
    // Publish the complete credential file only if there is no existing registration.
    linkSync(temporary, join(directory, provider + ".json"));
  } finally {
    unlinkSync(temporary);
  }
}

// Prefer one complete saved pair. Never mix a stored ID with a shell-provided secret.
export function providerGoogle(env: NodeJS.ProcessEnv = process.env) {
  const saved = readProvider("google");
  if (saved) return saved;
  if (env.GOOGLE_CLIENT_ID === undefined && env.GOOGLE_CLIENT_SECRET === undefined) return undefined;
  const { clientId, clientSecret } = readGoogleSettings(env);
  return { GOOGLE_CLIENT_ID: clientId, GOOGLE_CLIENT_SECRET: clientSecret };
}

export async function checkedProviders() {
  const github = readProvider("github");
  const smtp = readProvider("smtp");
  const google = providerGoogle();
  if (!github || !smtp) throw new Error("Complete private provider setup first.");
  await verifyGitHubApp(github);
  await verifySmtp(readSmtpSettings(smtp));
  delete github.GITHUB_APP_OWNER;
  return { ...github, ...smtp, ...google, NUTSHELL_LINKED_REVIEW: "1", NUTSHELL_PROVIDER_REVIEW: "1" };
}
