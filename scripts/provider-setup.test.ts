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

function send(path: string, form?: Record<string, string>, extra?: Record<string, string>) {
  return new Promise<{ status: number; body: string; location?: string }>((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port: (server.address() as AddressInfo).port,
      method: form ? "POST" : "GET", path, agent: false,
      headers: { host: "127.0.0.1:3445", origin: setupOrigin, cookie,
        "content-type": "application/x-www-form-urlencoded", ...extra },
    }, res => {
      const header = res.headers["set-cookie"]?.[0];
      if (header) cookie = header.split(";")[0]!;
      let body = "";
      res.on("data", chunk => { body += chunk; });
      res.once("end", () => resolve({ status: res.statusCode!, body, location: res.headers.location }));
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
  expect((await send("/")).body).toContain("Unlock setup");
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

it("binds the GitHub callback and its single-use state to the same browser", async () => {
  const csrf = await unlock();
  const { body } = await send("/github", { csrf });
  expect(body).toContain('action="https://github.com/settings/apps/new?state=');
  expect(body).toContain("your personal account");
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
  const manifest = /name="manifest" value="([^"]+)"/u.exec(body)![1]!.replaceAll("&quot;", '"');
  expect(JSON.parse(manifest)).toMatchObject({ public: false, default_events: [], request_oauth_on_install: false,
    default_permissions: { metadata: "read", contents: "write", pull_requests: "write" } });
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
