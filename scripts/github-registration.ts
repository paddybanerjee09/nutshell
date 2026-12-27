import { randomBytes } from "node:crypto";
import { readGitHubAppSettings } from "../packages/server/src/github-app-settings.ts";
import { createGitHubAppTransport } from "../packages/server/src/github-app-transport.ts";

const origin = "https://127.0.0.1:3443";
const permissions = { metadata: "read", contents: "write", pull_requests: "write" };
const maxBytes = 64 * 1024;

export function validOrganization(login: string) {
  return login.length <= 39 && /^[a-zA-Z0-9]+(?:-[a-zA-Z0-9]+)*$/u.test(login);
}

export function githubManifest(redirectUrl: string) {
  if (redirectUrl !== "https://127.0.0.1:3445/github/callback") throw new Error("Invalid registration callback.");
  // GitHub enables expiring user tokens by default. Sign-in and installation are separate steps.
  // GitHub validates even inactive webhook URLs. Manual sync needs neither a hook nor event subscriptions.
  return {
    name: "Nutshell " + randomBytes(6).toString("hex"),
    url: origin + "/",
    public: false,
    redirect_url: redirectUrl,
    callback_urls: [origin + "/api/auth/callback/github"],
    request_oauth_on_install: false,
    default_permissions: { ...permissions },
  };
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function ownerIdentity(owner: unknown) {
  if (!record(owner) || (owner.type !== "User" && owner.type !== "Organization") ||
    typeof owner.id !== "number" || !Number.isSafeInteger(owner.id) || owner.id < 1 ||
    typeof owner.login !== "string" || !owner.login) throw new Error();
  return { login: owner.login, type: owner.type, identity: owner.type + ":" + owner.id };
}

// This one-time exchange has no bearer token. Never send a source credential or follow a redirect.
async function convert(code: string): Promise<unknown> {
  if (!/^[A-Za-z0-9_-]{8,512}$/u.test(code)) throw new Error();
  const url = "https://api.github.com/app-manifests/" + code + "/conversions";
  const response = await fetch(url, {
    method: "POST", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(15_000),
    headers: { Accept: "application/vnd.github+json", "User-Agent": "Nutshell", "X-GitHub-Api-Version": "2026-03-10" },
  });
  const reader = response.body?.getReader();
  if (!reader) throw new Error();
  try {
    if (response.status !== 201 || response.redirected || (response.url && response.url !== url) ||
      Number(response.headers.get("content-length")) > maxBytes) throw new Error();
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let length = 0;
    let body = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return JSON.parse(body + decoder.decode());
      length += value.byteLength;
      if (length > maxBytes) throw new Error();
      body += decoder.decode(value, { stream: true });
    }
  } finally {
    void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

export async function exchangeGitHubManifest(code: string, organization: string | null = null): Promise<Record<string, string>> {
  try {
    if (organization !== null && !validOrganization(organization)) throw new Error();
    const data = await convert(code);
    if (!record(data) || data.public === true || !Number.isSafeInteger(data.id) || typeof data.client_id !== "string" ||
      typeof data.client_secret !== "string" || typeof data.pem !== "string") throw new Error();
    const owner = ownerIdentity(data.owner);
    if (organization === null ? owner.type !== "User" :
      owner.type !== "Organization" || owner.login.toLowerCase() !== organization.toLowerCase()) throw new Error();
    // A disabled webhook may have no secret. Keep signed local replay isolated in that case.
    const webhook = data.webhook_secret ?? randomBytes(32).toString("base64url");
    if (typeof webhook !== "string" || !/^[A-Za-z0-9_.-]+$/u.test(webhook)) throw new Error();
    const settings = {
      GITHUB_APP_ID: String(data.id),
      GITHUB_APP_OWNER: owner.identity,
      GITHUB_APP_CLIENT_ID: data.client_id,
      GITHUB_APP_CLIENT_SECRET: data.client_secret,
      GITHUB_APP_PRIVATE_KEY: data.pem.replaceAll("\r\n", "\n").trim(),
      GITHUB_APP_WEBHOOK_SECRET: webhook,
    };
    readGitHubAppSettings(settings);
    return settings;
  } catch {
    throw new Error("GitHub App registration could not be completed. Check your GitHub App settings before restarting.");
  }
}

export async function verifyGitHubApp(settings: Readonly<Record<string, string | undefined>>): Promise<{ slug: string }> {
  try {
    if (!record(settings)) throw new Error();
    const app = readGitHubAppSettings(settings);
    const result = await createGitHubAppTransport(app).appRequest("/app");
    if (!record(result) || result.public === true || result.id !== Number(app.appId) || result.client_id !== app.clientId ||
      typeof result.slug !== "string" || !/^[a-z\d][a-z\d-]{0,99}$/u.test(result.slug)) throw new Error();
    // The original personal-only wizard did not record an owner. New registrations pin the stable ID across renames.
    if (settings.GITHUB_APP_OWNER !== undefined && ownerIdentity(result.owner).identity !== settings.GITHUB_APP_OWNER) throw new Error();
    const grants = result.permissions;
    if (!record(grants) || !Object.entries(permissions).every(([key, level]) => grants[key] === level)) throw new Error();
    return { slug: result.slug };
  } catch {
    throw new Error("Check the GitHub App ID, client ID, private key and repository permissions.");
  }
}
