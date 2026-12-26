import { randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import type { IncomingMessage, RequestListener, ServerResponse } from "node:http";
import { readSmtpSettings, verifySmtp } from "@nutshell/server/smtp";
import { exchangeGitHubManifest, githubManifest, verifyGitHubApp } from "./github-registration.ts";
import { checkedProviders, providerFields, readProvider, saveProvider } from "./provider-settings.ts";
import { setupPage } from "./provider-setup-view.ts";

export const setupOrigin = "https://127.0.0.1:3445";
const cookie = "__Host-nutshell-setup";
const key = () => randomBytes(32).toString("base64url");
const lifetime = 30 * 60_000;
const maxBytes = 48 * 1024;

async function fields(req: IncomingMessage) {
  if (req.headers.origin !== setupOrigin || req.headers["content-type"] !== "application/x-www-form-urlencoded" ||
      Number(req.headers["content-length"]) > maxBytes) throw new Error();
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const part of req.iterator({ destroyOnReturn: false })) {
    if ((size += part.length) > maxBytes) throw new Error();
    chunks.push(part);
  }
  const form = new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
  if (new Set(form.keys()).size !== form.size) throw new Error();
  return form;
}

function redirect(res: ServerResponse) {
  res.writeHead(303, { Location: "/" });
  res.end();
}

function matches(input: string | null, expected: string) {
  return !!input && /^[A-Za-z0-9_-]{43}$/u.test(input) && timingSafeEqual(Buffer.from(input), Buffer.from(expected));
}

function registration(state: string) {
  const manifest = JSON.stringify(githubManifest(setupOrigin + "/github/callback")).replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;").replaceAll("<", "&lt;");
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Register on GitHub · Nutshell</title>
    <style>body{color-scheme:dark;margin:10vh auto;max-width:580px;padding:20px;background:#1e1e1e;color:#dcddde;font:16px/1.6 system-ui}
    button{background:#7f6df2;color:#161616;font:600 15px system-ui;border:0;border-radius:4px;padding:14px}</style>
    <h1>Register on GitHub</h1><p>Review your private app on GitHub and return to this browser after creating it.
    Installation and repository selection happen separately. Nothing is installed by registering.</p>
    <form method="post" action="https://github.com/settings/apps/new?state=${state}">
    <input type="hidden" name="manifest" value="${manifest}"><button>Continue to GitHub</button></form></html>`;
}

export type VerifiedProviders = Awaited<ReturnType<typeof checkedProviders>>;
type Activate = (settings: VerifiedProviders, ready: () => void) => Promise<void>;

export function setupHandler(secret: string, activate: Activate): RequestListener {
  if (!/^[A-Za-z0-9_-]{43}$/u.test(secret)) throw new Error("Invalid setup key.");
  let session: { id: string; csrf: string; expires: number; state?: string } | undefined;
  let attempts = 0, windowEnds = 0;
  let busy = false, starting = false, activated = false;
  let error = "", notice = "";
  async function handle(req: IncomingMessage, res: ServerResponse) {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Security-Policy", "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; form-action 'self' https://github.com; base-uri 'none'; frame-ancestors 'none'");
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    if (req.headers.host !== "127.0.0.1:3445" || !req.url?.startsWith("/") || req.url.length > 2048) throw new Error();
    const url = new URL(req.url, setupOrigin);
    if (url.origin !== setupOrigin) throw new Error();
    const get = req.method === "GET";
    if (get && req.url === "/logo.png") {
      res.setHeader("Content-Type", "image/png");
      return res.end(readFileSync("assets/brand/nutshell-logo.png"));
    }
    if (session && session.expires <= Date.now()) session = undefined;
    const active = session && req.headers.cookie?.split(/;\s*/u).includes(cookie + "=" + session.id) ? session : undefined;
    if (get && req.url === "/") {
      if (starting && active) res.setHeader("Refresh", "5");
      return res.end(setupPage(active ? { csrf: active.csrf, github: !!readProvider("github"), smtp: !!readProvider("smtp"),
        error, notice, activated } : null));
    }
    if (busy || starting) { res.writeHead(409); return res.end("Setup is busy. Return to the setup page."); }
    const callback = get && url.pathname === "/github/callback";
    if (!callback && (req.method !== "POST" || url.search)) throw new Error();
    busy = true;
    try {
      if (callback) {
        if (!active?.state || url.searchParams.getAll("code").length !== 1 || url.searchParams.getAll("state").length !== 1 ||
            !matches(url.searchParams.get("state"), active.state) || readProvider("github")) throw new Error();
        delete active.state;
        error = notice = "";
        try {
          const github = await exchangeGitHubManifest(url.searchParams.get("code")!);
          await verifyGitHubApp(github);
          saveProvider("github", github);
          notice = "GitHub verified the app identity and repository permissions.";
        } catch {
          error = "Registration failed. Check GitHub developer settings for an existing app before trying again.";
        }
        return redirect(res);
      }
      const form = await fields(req);
      if (url.pathname === "/unlock") {
        if (Date.now() >= windowEnds) { windowEnds = Date.now() + 60_000; attempts = 0; }
        if (++attempts > 8) { res.writeHead(429); return res.end("Try again in a minute."); }
        if (form.size !== 1 || !matches(form.get("key"), secret)) {
          res.writeHead(403); return res.end("Invalid setup key. Return to setup and use the key on this computer.");
        }
        session = { id: key(), csrf: key(), expires: Date.now() + lifetime };
        res.setHeader("Set-Cookie", cookie + "=" + session.id + "; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=1800");
        return redirect(res);
      }
      if (!active || !matches(form.get("csrf"), active.csrf)) throw new Error();
      if (url.pathname === "/lock") {
        session = undefined;
        res.setHeader("Set-Cookie", cookie + "=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0");
        return redirect(res);
      }
      if (activated) throw new Error();
      error = notice = "";
      if (url.pathname === "/github" && !readProvider("github")) {
        active.state = key();
        return res.end(registration(active.state));
      }
      if (url.pathname === "/smtp" && !readProvider("smtp")) {
        const smtp = Object.fromEntries(providerFields.smtp.map(name => [name, form.get(name) ?? ""]));
        try {
          await verifySmtp(readSmtpSettings(smtp));
          saveProvider("smtp", smtp);
          notice = "SMTP authentication succeeded. No message was sent.";
        } catch {
          error = "Check the SMTP server, port, credentials, sender and allowed email addresses. No message was sent.";
        }
        return redirect(res);
      }
      if (url.pathname !== "/activate") throw new Error();
      let settings: VerifiedProviders;
      try { settings = await checkedProviders(); }
      catch { error = "Both connections must pass verification. The current app is unchanged."; return redirect(res); }
      starting = true;
      notice = "Starting Nutshell with GitHub and SMTP. Keep this page open while the app builds.";
      void activate(settings, () => { starting = false; activated = true; }).catch(() => {
        starting = false;
        notice = "";
        error = "Startup failed. Check the local launcher and service health before trying again.";
      });
      return redirect(res);
    } finally { busy = false; }
  }
  return (req, res) => {
    void handle(req, res).catch(() => {
      if (!res.headersSent) res.writeHead(400);
      res.end("Setup request refused. Return to the local setup page.");
    });
  };
}
