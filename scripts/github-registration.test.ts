import { generateKeyPairSync, verify } from "node:crypto";
import { parseEnv } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readGitHubAppSettings } from "../packages/server/src/github-app-settings.ts";
import { exchangeGitHubManifest, githubManifest, verifyGitHubApp } from "./github-registration.ts";

const redirect = "https://127.0.0.1:3445/github/callback";
const code = "temporary-12345";
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const pem = privateKey.export({ type: "pkcs1", format: "pem" }).toString();
const identity = {
  id: 173, slug: "nutshell-private", client_id: "Iv1.synthetic",
  permissions: { contents: "write", pull_requests: "write", metadata: "read" },
};
const conversion = { ...identity, client_secret: "synthetic-client-secret", webhook_secret: "w".repeat(40), pem };
const mock = vi.fn<typeof fetch>();
const created = () => Response.json(conversion, { status: 201 });

beforeEach(() => {
  mock.mockReset();
  vi.stubGlobal("fetch", mock);
});
afterEach(() => vi.unstubAllGlobals());

describe("private GitHub App registration", () => {
  it("separates registration and OAuth, disables webhooks and requests only the manual review grants", () => {
    const manifest = githubManifest(redirect);
    expect(manifest).toEqual({
      name: expect.stringMatching(/^Nutshell [0-9a-f]{12}$/u),
      url: "https://127.0.0.1:3443/", public: false, redirect_url: redirect,
      callback_urls: ["https://127.0.0.1:3443/api/auth/callback/github"], request_oauth_on_install: false,
      hook_attributes: { active: false, url: "https://127.0.0.1:3443/api/github/webhook" },
      default_events: [], default_permissions: identity.permissions,
    });
    expect(() => githubManifest("https://other.example/github/callback")).toThrow();
    expect(() => githubManifest(redirect + "?extra=1")).toThrow();
    expect(mock).not.toHaveBeenCalled();
  });

  it("converts once without a bearer token and verifies the saved identity using only an App JWT", async () => {
    mock.mockResolvedValueOnce(created()).mockResolvedValueOnce(Response.json(identity));
    const settings = await exchangeGitHubManifest(code);
    expect(Object.keys(settings).sort()).toEqual(["GITHUB_APP_CLIENT_ID", "GITHUB_APP_CLIENT_SECRET", "GITHUB_APP_ID",
      "GITHUB_APP_PRIVATE_KEY", "GITHUB_APP_WEBHOOK_SECRET"]);
    expect(settings.GITHUB_APP_WEBHOOK_SECRET).toBe(conversion.webhook_secret);
    const stored = parseEnv(Object.entries(settings).map(([key, value]) => key + "=" + JSON.stringify(value)).join("\n"));
    expect(readGitHubAppSettings(stored).privateKey === pem.trim()).toBe(true);
    expect(await verifyGitHubApp(stored)).toEqual({ slug: identity.slug });
    expect(mock).toHaveBeenCalledTimes(2);
    const [[exchangeUrl, post], [identityUrl, get]] = [mock.mock.calls[0]!, mock.mock.calls[1]!];
    expect(exchangeUrl).toBe("https://api.github.com/app-manifests/" + code + "/conversions");
    expect(post).toMatchObject({ method: "POST", redirect: "error", cache: "no-store", signal: expect.any(AbortSignal) });
    expect(new Headers(post?.headers).has("authorization")).toBe(false);
    expect(String(identityUrl)).toBe("https://api.github.com/app");
    expect(get).toMatchObject({ method: "GET", redirect: "error", cache: "no-store" });
    const [header, body, signature] = new Headers(get?.headers).get("authorization")!.slice(7).split(".");
    expect(JSON.parse(Buffer.from(body!, "base64url").toString()).iss).toBe(identity.client_id);
    expect(verify("RSA-SHA256", Buffer.from(header + "." + body), publicKey, Buffer.from(signature!, "base64url"))).toBe(true);
  });

  it("generates independent local replay secrets for disabled webhooks", async () => {
    for (const webhook_secret of [null, undefined]) {
      mock.mockResolvedValueOnce(Response.json({ ...conversion, webhook_secret }, { status: 201 }));
    }
    const a = await exchangeGitHubManifest(code);
    const b = await exchangeGitHubManifest("another-code");
    expect(a.GITHUB_APP_WEBHOOK_SECRET).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    expect(a.GITHUB_APP_WEBHOOK_SECRET).not.toBe(b.GITHUB_APP_WEBHOOK_SECRET);
  });

  it("rejects invalid codes and missing configuration before any network request", async () => {
    for (const invalid of ["", "../another/path", code + "?other", "x".repeat(513)]) {
      await expect(exchangeGitHubManifest(invalid)).rejects.toThrow("registration could not be completed");
    }
    await expect(verifyGitHubApp({})).rejects.toThrow("Check the GitHub App ID");
    expect(mock).not.toHaveBeenCalled();
  });

  it("rejects redirects, provider errors and malformed or oversized credentials without disclosing details", async () => {
    const leak = "redact-this-secret";
    mock.mockRejectedValueOnce(new Error(leak + code));
    const responses = [
      Response.redirect("https://other.example"), Response.json({ message: leak }, { status: 422 }),
      Response.json(conversion), new Response(leak, { status: 201 }),
      ...[{ id: -1 }, { client_id: null }, { client_secret: leak + "\n" }, { pem: leak }, { webhook_secret: leak },
        { extra: "x".repeat(65_536) }].map(extra => Response.json({ ...conversion, ...extra }, { status: 201 })),
    ];
    for (const response of responses) mock.mockResolvedValueOnce(response);
    for (let i = 0; i <= responses.length; i++) {
      await expect(exchangeGitHubManifest(code)).rejects.toThrow(/^GitHub App registration could not be completed\. Check your GitHub App settings before restarting\.$/u);
    }
    expect(mock).toHaveBeenCalledTimes(responses.length + 1);
  });

  it("rejects mismatched identities, invalid slugs and insufficient repository permissions", async () => {
    mock.mockResolvedValueOnce(created());
    const settings = await exchangeGitHubManifest(code);
    for (const extra of [{ id: 174 }, { client_id: "Iv1.another" }, { slug: "../path" },
      { permissions: null }, { permissions: { ...identity.permissions, contents: "read" } },
      { permissions: { metadata: "read", contents: "write" } }]) {
      mock.mockResolvedValueOnce(Response.json({ ...identity, ...extra }));
      await expect(verifyGitHubApp(settings)).rejects.toThrow("Check the GitHub App ID");
    }
  });
});
