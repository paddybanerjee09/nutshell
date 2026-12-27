import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setupHandler, setupOrigin } from "./provider-setup.ts";
import { checkedProviders, saveProvider } from "./provider-settings.ts";
import { exchangeGitHubManifest, verifyGitHubApp } from "./github-registration.ts";
import { verifySmtp } from "@nutshell/server/smtp";

const store = vi.hoisted(() => new Map<string, Record<string, string>>());
vi.mock("./provider-settings.ts", async original => ({
  ...await original<typeof import("./provider-settings.ts")>(),
  readProvider: (name: string) => store.get(name),
  saveProvider: vi.fn((name: string, data: Record<string, string>) => { store.set(name, data); }),
  checkedProviders: vi.fn(),
}));
vi.mock("./github-registration.ts", async original => ({
  ...await original<typeof import("./github-registration.ts")>(),
  exchangeGitHubManifest: vi.fn(), verifyGitHubApp: vi.fn(),
}));
vi.mock("@nutshell/server/smtp", async original => ({
  ...await original<typeof import("@nutshell/server/smtp")>(), verifySmtp: vi.fn(),
}));

const secret = randomBytes(32).toString("base64url");
const activate = vi.fn<Parameters<typeof setupHandler>[1]>();
let server: Server;
let cookie: string;
const details = {
  SMTP_HOST: "smtp.example.test", SMTP_PORT: "465", SMTP_USER: "sender", SMTP_PASSWORD: "only-a-test-value",
  SMTP_FROM: "from@example.test", SMTP_RECIPIENTS: "reviewer@example.test",
};
const google = {
  GOOGLE_CLIENT_ID: "nutshell-test-client.apps.googleusercontent.com",
  GOOGLE_CLIENT_SECRET: randomBytes(24).toString("base64url"),
};

beforeEach(async () => {
  store.clear();
  vi.resetAllMocks();
  cookie = "";
  server = createServer(setupHandler(secret, activate));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
});

afterEach(async () => {
  server.close();
  await once(server, "close");
});

function send(path: string, form?: Record<string, string> | URLSearchParams, extra?: Record<string, string>) {
  return new Promise<{ status: number; body: string; location?: string; referrerPolicy?: string | string[] }>((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port: (server.address() as AddressInfo).port,
      method: form ? "POST" : "GET", path, agent: false,
      headers: { host: "127.0.0.1:3445", origin: setupOrigin, cookie,
        "content-type": "application/x-www-form-urlencoded", ...extra },
    }, res => {
      const header = res.headers["set-cookie"]?.[0];
      if (header) cookie = header.split(";")[0]!;
      let body = "";
      res.on("data", chunk => { body += chunk; });
      res.once("end", () => resolve({ status: res.statusCode!, body, location: res.headers.location,
        referrerPolicy: res.headers["referrer-policy"] }));
    });
    req.on("error", reject);
    req.end(form && new URLSearchParams(form).toString());
  });
}

async function unlock() {
  expect(await send("/unlock", { key: secret })).toMatchObject({ status: 303, location: "/" });
  const { body } = await send("/");
  expect(body).not.toContain(secret);
  const csrf = /name="csrf" value="([^"]+)"/u.exec(body)?.[1];
  if (!csrf) throw new Error("No setup form.");
  return csrf;
}

it("requires the private key, exact loopback host, request origin, session and form token", async () => {
  const locked = await send("/");
  expect(locked.body).toContain("Unlock setup");
  expect(locked.referrerPolicy).toBe("same-origin");
  expect((await send("/", undefined, { host: "other.test" })).status).toBe(400);
  expect((await send("/unlock", { key: secret }, { origin: "https://other.test" })).status).toBe(400);
  expect((await send("/unlock", { key: "invalid" })).status).toBe(403);
  expect((await send("/smtp", details)).status).toBe(400);
  const csrf = await unlock();
  expect((await send("/smtp", { ...details, csrf: "bad" })).status).toBe(400);
  expect((await send("/lock", { csrf })).status).toBe(303);
  expect((await send("/activate", { csrf })).status).toBe(400);
  expect(activate).not.toHaveBeenCalled();
  expect(verifySmtp).not.toHaveBeenCalled();
});

it("accepts Google settings only through the unlocked form with one value per field", async () => {
  expect((await send("/")).body).not.toContain('action="/google"');
  const csrf = await unlock();
  const form = { ...google, csrf };
  expect((await send("/google")).status).toBe(400);
  expect((await send("/google", form, { cookie: "" })).status).toBe(400);
  expect((await send("/google", { ...form, csrf: "wrong" })).status).toBe(400);
  expect((await send("/google", { ...form, SMTP_PASSWORD: "unrelated" })).status).toBe(400);
  const duplicate = new URLSearchParams(form);
  duplicate.append("GOOGLE_CLIENT_SECRET", google.GOOGLE_CLIENT_SECRET);
  expect((await send("/google", duplicate)).status).toBe(400);
  expect(saveProvider).not.toHaveBeenCalled();
});

it("rejects malformed Google credentials without displaying them", async () => {
  const csrf = await unlock();
  for (const invalid of [
    { GOOGLE_CLIENT_ID: google.GOOGLE_CLIENT_ID + ".example.test" },
    { GOOGLE_CLIENT_ID: "bad id.apps.googleusercontent.com" },
    { GOOGLE_CLIENT_SECRET: "x".repeat(15) },
    { GOOGLE_CLIENT_SECRET: "x".repeat(257) },
    { GOOGLE_CLIENT_SECRET: google.GOOGLE_CLIENT_SECRET + "!" },
  ]) {
    const form = { ...google, ...invalid, csrf };
    expect(await send("/google", form)).toMatchObject({ status: 303, location: "/", body: "" });
    const { body } = await send("/");
    expect(body).toContain('role="alert"');
    expect(body).not.toContain(form.GOOGLE_CLIENT_ID);
    expect(body).not.toContain(form.GOOGLE_CLIENT_SECRET);
  }
  expect(saveProvider).not.toHaveBeenCalled();
});

it("shows the exact Google callback and saves credentials once without exposing or activating them", async () => {
  const csrf = await unlock();
  const form = (await send("/")).body;
  expect(form).toContain('action="/google"');
  expect(form).toContain("https://127.0.0.1:3443/api/auth/callback/google");
  expect(form).toContain('name="GOOGLE_CLIENT_ID"');
  expect(form).toMatch(/<input(?=[^>]*type="password")(?=[^>]*name="GOOGLE_CLIENT_SECRET")/u);
  expect(await send("/google", { ...google, csrf })).toMatchObject({ status: 303, location: "/", body: "" });
  expect(saveProvider).toHaveBeenCalledWith("google", google);
  const saved = (await send("/")).body;
  expect(saved).toContain("Google sign-in · Saved");
  expect(saved).not.toContain('action="/google"');
  expect(saved).not.toContain(google.GOOGLE_CLIENT_ID);
  expect(saved).not.toContain(google.GOOGLE_CLIENT_SECRET);
  expect(saved).not.toContain('action="/activate"');
  expect((await send("/google", { ...google, csrf, GOOGLE_CLIENT_SECRET: "a".repeat(32) })).status).toBe(400);
  expect(saveProvider).toHaveBeenCalledOnce();
  expect(activate).not.toHaveBeenCalled();
  expect(verifySmtp).not.toHaveBeenCalled();
});

it("offers all three providers when Google is saved alongside GitHub and SMTP", async () => {
  store.set("github", { GITHUB_APP_ID: "1234" });
  store.set("smtp", details);
  const csrf = await unlock();
  expect((await send("/")).body).toContain("Activate GitHub and email");
  expect((await send("/google", { ...google, csrf })).status).toBe(303);
  expect((await send("/")).body).toContain("Activate all three providers");
  const settings = { ...google, NUTSHELL_LINKED_REVIEW: "1", NUTSHELL_PROVIDER_REVIEW: "1" } as const;
  vi.mocked(checkedProviders).mockResolvedValueOnce(settings);
  activate.mockImplementationOnce(async (_, ready) => { ready(); });
  expect((await send("/activate", { csrf })).status).toBe(303);
  expect(activate).toHaveBeenCalledWith(settings, expect.any(Function));
  const active = (await send("/")).body;
  expect(active).toContain("Continue with Google");
  expect(active).not.toContain(google.GOOGLE_CLIENT_SECRET);
});

function expectManualRegistration(body: string) {
  const value = /name="manifest" value="([^"]+)"/u.exec(body)![1]!.replaceAll("&quot;", '"');
  const manifest = JSON.parse(value);
  expect(manifest).not.toHaveProperty("hook_attributes");
  expect(manifest).not.toHaveProperty("default_events");
  expect(manifest).toMatchObject({
    public: false, request_oauth_on_install: false,
    redirect_url: setupOrigin + "/github/callback",
    callback_urls: ["https://127.0.0.1:3443/api/auth/callback/github"],
    default_permissions: { metadata: "read", contents: "write", pull_requests: "write" },
  });
}

it("binds the GitHub callback and its single-use state to the same browser", async () => {
  const csrf = await unlock();
  const { body } = await send("/github", { csrf });
  expect(body).toContain('action="https://github.com/settings/apps/new?state=');
  expect(body).toContain("your personal account");
  expectManualRegistration(body);
  const state = /apps\/new\?state=([\w-]+)/u.exec(body)?.[1];
  expect(state).toHaveLength(43);
  const callback = "/github/callback?state=" + state + "&code=controlled12345";
  expect((await send(callback, undefined, { cookie: "" })).status).toBe(400);
  expect((await send(callback + "&state=other")).status).toBe(400);
  expect(exchangeGitHubManifest).not.toHaveBeenCalled();
  vi.mocked(exchangeGitHubManifest).mockResolvedValueOnce({ GITHUB_APP_ID: "1234" });
  vi.mocked(verifyGitHubApp).mockResolvedValueOnce({ slug: "private-test" });
  expect(await send(callback)).toMatchObject({ status: 303, location: "/" });
  expect(exchangeGitHubManifest).toHaveBeenCalledWith("controlled12345", null);
  expect(verifyGitHubApp).toHaveBeenCalledWith({ GITHUB_APP_ID: "1234" });
  expect(saveProvider).toHaveBeenCalledWith("github", { GITHUB_APP_ID: "1234" });
  store.clear();
  expect((await send(callback)).status).toBe(400);
  expect(exchangeGitHubManifest).toHaveBeenCalledTimes(1);
});

it("previews a private organization registration and checks the owner selected in this session", async () => {
  const csrf = await unlock();
  expect((await send("/")).body).toContain("GitHub organization (optional)");
  const previous = (await send("/github", { csrf, organization: "" })).body;
  const oldState = /apps\/new\?state=([\w-]+)/u.exec(previous)![1];
  const { body } = await send("/github", { csrf, organization: "Studio-Team" });
  expect(body).toContain('action="https://github.com/organizations/Studio-Team/settings/apps/new?state=');
  expect(body).toContain("<strong>Studio-Team</strong>");
  expect(body).not.toContain(csrf);
  expect(body).not.toContain(secret);
  expectManualRegistration(body);
  expect((await send("/github/callback?code=controlled12345&state=" + oldState)).status).toBe(400);
  expect(exchangeGitHubManifest).not.toHaveBeenCalled();
  const state = /apps\/new\?state=([\w-]+)/u.exec(body)![1];
  const callback = "/github/callback?code=controlled12345&state=" + state + "&organization=other";
  vi.mocked(exchangeGitHubManifest).mockResolvedValueOnce({ GITHUB_APP_OWNER: "Organization:601" });
  vi.mocked(verifyGitHubApp).mockRejectedValueOnce(new Error("owner mismatch"));
  expect((await send(callback)).status).toBe(303);
  expect(exchangeGitHubManifest).toHaveBeenCalledWith("controlled12345", "Studio-Team");
  expect(saveProvider).not.toHaveBeenCalled();
  expect((await send("/")).body).toContain("Registration failed");
  expect((await send(callback)).status).toBe(400);
});

it("refuses invalid organization names without reflecting them or falling back to a personal app", async () => {
  const csrf = await unlock();
  for (const organization of ["../settings", "a?b", "bad/name", " ", "-start", "end-", "a--b", "a".repeat(40), '"><script>']) {
    expect(await send("/github", { csrf, organization })).toMatchObject({ status: 303, location: "/" });
    const { body } = await send("/");
    expect(body).toContain('role="alert"');
    expect(body).not.toContain("https://github.com/");
    expect(body).not.toContain("<script>");
  }
  expect(exchangeGitHubManifest).not.toHaveBeenCalled();
});

it("never exposes credentials and verifies both providers before activation", async () => {
  const csrf = await unlock();
  vi.mocked(verifySmtp).mockRejectedValueOnce(new Error(details.SMTP_PASSWORD));
  expect((await send("/smtp", { ...details, csrf })).status).toBe(303);
  expect((await send("/")).body).not.toContain(details.SMTP_PASSWORD);
  expect(saveProvider).not.toHaveBeenCalled();
  vi.mocked(verifySmtp).mockResolvedValueOnce();
  await send("/smtp", { ...details, csrf });
  expect(saveProvider).toHaveBeenCalledWith("smtp", details);
  expect((await send("/smtp", { ...details, csrf })).status).toBe(400);
  vi.mocked(checkedProviders).mockRejectedValueOnce(new Error("missing"));
  await send("/activate", { csrf });
  expect(activate).not.toHaveBeenCalled();
  expect((await send("/")).body).toContain("unchanged");
  vi.mocked(checkedProviders).mockResolvedValueOnce({ NUTSHELL_LINKED_REVIEW: "1", NUTSHELL_PROVIDER_REVIEW: "1" });
  activate.mockImplementationOnce(async (_, ready) => { ready(); });
  await send("/activate", { csrf });
  expect(activate).toHaveBeenCalledOnce();
  expect((await send("/")).body).toContain("GitHub and email are active");
  expect((await send("/activate", { csrf })).status).toBe(400);
});
