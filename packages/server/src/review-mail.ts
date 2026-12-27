import { createHash, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, RequestListener, ServerResponse } from "node:http";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { z } from "zod";
import { sendSmtp, type SmtpSettings } from "./smtp.ts";
import { endpoint, keyPattern, maxBytes, postReviewCapture, taskCapture, timeout, type MailEndpoint } from "./task-mail.ts";

const message = z.strictObject({
  email: z.email().max(254), purpose: z.enum(["verify", "reset", "address"]),
  url: z.url().max(4096).refine(value => {
    const url = URL.parse(value);
    return !!url && url.protocol === "https:" && !url.username && !url.password && !/[\p{Cc}]/u.test(value);
  }),
}).refine(({ purpose, url }) => {
  const target = new URL(url);
  if (purpose === "address") return target.pathname === "/app/account" && /^#verify-address=[A-Za-z0-9_-]{43}$/u.test(target.hash);
  if (purpose === "verify") return target.pathname === "/api/auth/verify-email" && !!target.searchParams.get("token");
  return /^\/api\/auth\/reset-password\/[^/]+$/u.test(target.pathname);
});
type Message = z.infer<typeof message>;
const captureMessage = z.union([message.refine(value => new URL(value.url).origin === "https://127.0.0.1:3443"), taskCapture]);

export async function sendAccountLink(
  config: (MailEndpoint & { ca: string }) | SmtpSettings, email: string, purpose: Message["purpose"], url: string, origin: string,
  db?: NodePgDatabase,
): Promise<void> {
  const payload = message.safeParse({ email, purpose, url });
  if (!payload.success || new URL(url).origin !== origin) throw new Error("Invalid account link.");
  if ("recipients" in config) {
    if (config.hosted && config.hosted.origin !== origin) throw new Error("Invalid account link.");
    return sendSmtp(config, { email, ...renderLink(payload.data) }, purpose, db);
  }
  await postReviewCapture(config, JSON.stringify(payload.data));
}

function matches(input: string | undefined, expected: string) {
  if (!input) return false;
  const bytes = Buffer.from(input);
  return bytes.length === expected.length && timingSafeEqual(bytes, Buffer.from(expected));
}

async function readBody(req: IncomingMessage) {
  if (Number(req.headers["content-length"]) > maxBytes) return null;
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > maxBytes) return null;
    chunks.push(chunk);
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
}

function escapeHtml(text: string) {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

const linkCopy = {
  verify: ["Verify your Nutshell email", "Confirm your address, then sign in with your password.", "Verify email"],
  reset: ["Set your Nutshell password", "Use this private link to choose a new password.", "Set password"],
  address: ["Confirm your email for Nutshell", "Open this link in the browser where you requested it in account settings.", "Confirm email address"],
} as const;

function renderLink({ url, purpose }: Message) {
  const [subject, intro, label] = linkCopy[purpose];
  const advice = "Keep this link private. If you didn’t request it, ignore this email.";
  const text = [intro, url, advice].join("\n\n");
  return { subject, text, html: `<p>${intro}</p><a href="${escapeHtml(url)}" rel="noreferrer">${label}</a><p>${advice}</p>` };
}

function renderMail(mail: z.infer<typeof captureMessage>, received: Date) {
  const tag = mail.purpose === "task" ? `data-task-mail="${mail.kind}"` : `data-message="${mail.purpose}"`;
  const { subject, html, text } = mail.purpose === "task" ? mail : renderLink(mail);
  return `<article ${tag}>
    <h2>${escapeHtml(subject)}</h2>
    <div class="meta">To ${escapeHtml(mail.email)} · <time datetime="${received.toISOString()}">${received.toUTCString()}</time></div>
    <section aria-label="HTML email">${html}</section>
    <details><summary>Plain text</summary><pre>${escapeHtml(text)}</pre></details>
  </article>`;
}

function page(content: string) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <link rel="icon" type="image/png" href="/logo.png"><title>Local mail · Nutshell</title>
  <style>
    *{box-sizing:border-box}
    body{color-scheme:light;background:#ffffff;color:#30303b;font:16px/1.6 Inter,-apple-system,"Segoe UI",sans-serif;margin:0}
    header{background:#ffffff;border-bottom:1px solid #e2e2eb}
    main,header div{width:min(700px,100% - 40px);margin:auto;overflow-wrap:anywhere}
    header strong{display:flex;align-items:center;gap:8px;font-size:19px}header img{width:40px;height:auto}
    header div{padding:12px 0;display:flex;gap:16px;align-items:center;justify-content:space-between}
    header,button,.meta,summary,label,a{font-size:13px}
    main{padding:clamp(20px,6vw,52px) 0}
    h1{font-size:32px;letter-spacing:-.03em;margin:0}
    h2{font-size:18px;margin:0 0 2px}
    a{color:#6242ce}
    article a{display:inline-block;min-height:44px;font-size:16px;padding:9px 0}
    .meta,header span{color:#616172}
    form,article{margin-top:24px;padding-top:22px;border-top:1px solid #d3d3df}
    input,button,pre{background:#f5f5f9;border:1px solid #d3d3df;color:inherit;border-radius:4px;padding:10px 14px}
    input{display:block;background:#ffffff;border-color:#9393a4;caret-color:#6242ce;width:min(100%,380px);font-size:16px;margin:6px 0 14px}
    button,summary{cursor:pointer;min-height:42px}
    button{font-weight:600;background:#6242ce;color:white;border:0}
    summary{padding:10px 0;text-decoration:underline}
    button:hover{background:#4d31ae}summary:hover{background:#efeff6}
    :focus-visible{outline:2px solid #6242ce;outline-offset:3px}
    pre{font-family:"JetBrains Mono","Fira Code",monospace}
    pre{white-space:pre-wrap;font-size:14px}
  </style></head><body><header><div><strong><img src="/logo.png" alt="" width="192" height="192">Nutshell</strong><span>Local review only</span></div></header>
  <main><h1>Local mail</h1><div class="meta">Messages stay on this machine. No email is sent.</div>
  ${content}</main></body></html>`;
}

function unlock(error = false) {
  return page(`<form action="/" method="post" autocomplete="off">
    <label for="key">Viewer key</label>
    <input id="key" name="key" type="password" maxlength="128" required autocomplete="off">
    ${error ? '<p role="alert">Check your viewer key and try again.</p>' : ""}
    <button type="submit">Open inbox</button>
  </form>`);
}

function recentMail() {
  const inbox = new Map<string, { html: string; timer: NodeJS.Timeout }>();

  function remove(key: string) {
    clearTimeout(inbox.get(key)?.timer);
    inbox.delete(key);
  }

  function put(key: string, html: string) {
    remove(key);
    if (inbox.size >= 50) remove(inbox.keys().next().value!);
    const timer = setTimeout(() => remove(key), 5 * 60_000).unref();
    inbox.set(key, { html, timer });
  }
  return { put, render: () => Array.from(inbox.values(), ({ html }) => html).reverse().join("") };
}

export function createReviewMailHandler(config: MailEndpoint & { viewerKey: string; logo?: Buffer }): RequestListener {
  const { origin, host } = endpoint(config);
  const { viewerKey, captureKey } = config;
  if (!keyPattern.test(viewerKey) || viewerKey === captureKey) throw new Error("A separate local mail viewer key is required.");
  const links = recentMail();
  const tasks = recentMail();
  // A retry after a lost acknowledgement must not resurface a message or extend
  // its lifetime. Keep only a bounded fingerprint history beyond the viewer TTL.
  const receipts = new Map<string, string>();
  function capture(mail: z.infer<typeof captureMessage>) {
    if (mail.purpose !== "task") {
      links.put(mail.purpose + ":" + mail.email, renderMail(mail, new Date()));
      return 204;
    }
    const fingerprint = createHash("sha256").update(JSON.stringify(mail)).digest("base64url");
    const saved = receipts.get(mail.id);
    if (saved) return saved === fingerprint ? 204 : 409;
    tasks.put(mail.id, renderMail(mail, new Date()));
    if (receipts.size >= 512) receipts.delete(receipts.keys().next().value!);
    receipts.set(mail.id, fingerprint);
    return 204;
  }

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const send = (status: number, html?: string) => {
      res.writeHead(status, {
        "Content-Type": "text/html; charset=utf-8", "Cache-Control": "private, no-store",
        "Content-Security-Policy": "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
        "Referrer-Policy": "same-origin", "X-Content-Type-Options": "nosniff", "Cross-Origin-Resource-Policy": "same-origin",
        "Connection": "close",
      });
      res.end(html);
    };
    if (req.headersDistinct.host?.length !== 1 || req.headers.host !== host) return send(403);
    if (req.method === "GET" && req.url === "/logo.png" && config.logo) {
      res.writeHead(200, {
        "Content-Type": "image/png", "X-Content-Type-Options": "nosniff",
        "Cross-Origin-Resource-Policy": "same-origin", "Cache-Control": "private, max-age=3600",
      });
      res.end(config.logo);
      return;
    }
    if (req.method === "GET" && req.url === "/") return send(200, unlock());
    if (req.method !== "POST" || (req.url !== "/" && req.url !== "/capture")) return send(404);
    const type = req.headers["content-type"]?.split(";")[0]?.toLowerCase();
    if (req.url === "/capture") {
      if (req.headers.origin !== undefined || req.headersDistinct.authorization?.length !== 1 ||
          !matches(req.headers.authorization, "Bearer " + captureKey)) return send(403);
      if (type !== "application/json") return send(415);
      const body = await readBody(req);
      if (body === null) return send(413);
      const payload = captureMessage.safeParse(JSON.parse(body));
      if (!payload.success) return send(400);
      return send(capture(payload.data));
    }
    if (req.headers.origin !== origin) return send(403);
    if (type !== "application/x-www-form-urlencoded") return send(415);
    const body = await readBody(req);
    if (body === null) return send(413);
    const form = new URLSearchParams(body);
    if (form.size !== 1 || !matches(form.get("key") ?? undefined, viewerKey)) return send(403, unlock(true));
    const messages = links.render() + tasks.render();
    return send(200, page(`<p>Recent task emails and each address’s latest account links appear here for five minutes.</p>
      <a href="/">Lock inbox</a>${messages || '<p role="status">No recent messages.</p>'}`));
  }

  return (req, res) => {
    const deadline = setTimeout(() => req.destroy(), timeout).unref();
    res.once("close", () => clearTimeout(deadline));
    handle(req, res).catch(() => {
      if (!res.headersSent) res.writeHead(400, { "Cache-Control": "private, no-store", Connection: "close" });
      res.end();
    });
  };
}
