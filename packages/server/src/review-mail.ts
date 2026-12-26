import { timingSafeEqual } from "node:crypto";
import type { IncomingMessage, RequestListener, ServerResponse } from "node:http";
import { request } from "node:https";
import { z } from "zod";

type MailEndpoint = { origin: string; captureKey: string };
const message = z.strictObject({
  email: z.email().max(254), otp: z.string().regex(/^\d{6}$/u), purpose: z.literal("verify-email").optional(),
});
type Message = z.infer<typeof message>;
const keyPattern = /^[A-Za-z0-9_-]{32,128}$/u;
const maxBytes = 2048;
const timeout = 5000;

function endpoint({ origin, captureKey }: MailEndpoint) {
  if (/^https:\/\/127\.0\.0\.1:\d{1,5}$/u.test(origin) && keyPattern.test(captureKey)) {
    const url = URL.parse(origin);
    if (url && url.origin === origin && url.port !== "0") return url;
  }
  throw new Error("Invalid local mail configuration.");
}

export async function sendReviewCode(
  config: MailEndpoint & { ca: string }, email: string, otp: string, purpose?: "verify-email",
): Promise<void> {
  const url = endpoint(config);
  const payload = message.safeParse({ email, otp, purpose });
  if (!payload.success || !config.ca?.includes("-----BEGIN CERTIFICATE-----")) throw new Error("Invalid local mail request.");
  const body = JSON.stringify(payload.data);
  const failure = new Error("Local mail capture failed.");
  await new Promise<void>((resolve, reject) => {
    const req = request(new URL("/capture", url), {
      method: "POST", agent: false, ca: config.ca, rejectUnauthorized: true, signal: AbortSignal.timeout(timeout),
      headers: {
        Authorization: "Bearer " + config.captureKey,
        "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body),
      },
    }, (response) => {
      // Only our empty acknowledgement counts. Never forward a code to a redirect.
      if (response.statusCode === 204) resolve();
      else reject(failure);
      response.destroy();
    });
    req.on("error", () => reject(failure));
    req.end(body);
  }).catch(() => { throw failure; });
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

function renderMail({ email, otp, purpose }: Message, received: Date) {
  const verify = purpose === "verify-email";
  const subject = verify ? "Verify your email for Nutshell" : "Your Nutshell sign-in code";
  const intro = verify
    ? "Enter this code in account settings to add this email address to your Nutshell account."
    : "Use this one-time code to sign in to Nutshell.";
  const expiry = "Your code expires in 5 minutes. Keep it private.";
  const advice = "If you didn’t request this code, you can ignore this email.";
  const text = [intro, otp, expiry, advice].join("\n\n");
  return `<article data-message>
    <h2>${subject}</h2>
    <div class="meta">To ${escapeHtml(email)} · <time datetime="${received.toISOString()}">${received.toUTCString()}</time></div>
    <section aria-label="HTML email">
      <p>${intro}</p><code data-otp>${otp}</code><p>${expiry}</p><p>${advice}</p>
    </section>
    <details><summary>Plain text</summary><pre>${escapeHtml(text)}</pre></details>
  </article>`;
}

function page(content: string) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Local mail · Nutshell</title>
  <style>
    *{box-sizing:border-box}
    body{color-scheme:dark;background:#1e1e1e;color:#dcddde;font:16px/1.6 Inter,-apple-system,"Segoe UI",sans-serif;margin:0}
    header{background:#161616;border-bottom:1px solid #2e2e2e}
    main,header div{width:min(700px,100% - 40px);margin:auto;overflow-wrap:anywhere}
    header div{padding:13px 0;display:flex;gap:16px;align-items:center;justify-content:space-between}
    header,button,.meta,summary,label,a{font-size:13px}
    main{padding:clamp(20px,6vw,52px) 0}
    h1{font-size:26px;letter-spacing:-.03em;margin:0}
    h2{font-size:18px;margin:0 0 2px}
    a{color:inherit}
    .meta,header span{color:#999999}
    form,article{margin-top:24px;padding-top:22px;border-top:1px solid #333333}
    input,button,code,pre{background:#181818;border:1px solid #333333;color:inherit;border-radius:4px;padding:10px 14px}
    input{display:block;background:#363636;caret-color:#7f6df2;width:min(100%,380px);font-size:16px;margin:6px 0 14px}
    button,summary{cursor:pointer;min-height:42px}
    button{font-weight:600;border-color:#999999}
    summary{padding:10px 0;text-decoration:underline}
    button:hover,summary:hover{background:#262626}
    :focus-visible{outline:2px solid #7f6df2;outline-offset:3px}
    code,pre{font-family:"JetBrains Mono","Fira Code",monospace}
    code{display:inline-block;letter-spacing:.16em;font-size:24px}
    pre{white-space:pre-wrap;font-size:14px}
  </style></head><body><header><div><strong>Nutshell</strong><span>Local review only</span></div></header>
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

export function createReviewMailHandler(config: MailEndpoint & { viewerKey: string }): RequestListener {
  const { origin, host } = endpoint(config);
  const { viewerKey, captureKey } = config;
  if (!keyPattern.test(viewerKey) || viewerKey === captureKey) throw new Error("A separate local mail viewer key is required.");
  const inbox = new Map<string, { html: string; timer: NodeJS.Timeout }>();

  function remove(key: string) {
    clearTimeout(inbox.get(key)?.timer);
    inbox.delete(key);
  }

  function capture(mail: Message) {
    const key = (mail.purpose ?? "sign-in") + ":" + mail.email;
    remove(key);
    if (inbox.size >= 50) remove(inbox.keys().next().value!);
    const timer = setTimeout(() => remove(key), 5 * 60_000).unref();
    inbox.set(key, { html: renderMail(mail, new Date()), timer });
  }

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const send = (status: number, html?: string) => {
      res.writeHead(status, {
        "Content-Type": "text/html; charset=utf-8", "Cache-Control": "private, no-store",
        "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
        "Referrer-Policy": "same-origin", "X-Content-Type-Options": "nosniff", "Cross-Origin-Resource-Policy": "same-origin",
        "Connection": "close",
      });
      res.end(html);
    };
    if (req.headersDistinct.host?.length !== 1 || req.headers.host !== host) return send(403);
    if (req.method === "GET" && req.url === "/") return send(200, unlock());
    if (req.method !== "POST" || (req.url !== "/" && req.url !== "/capture")) return send(404);
    const type = req.headers["content-type"]?.split(";")[0]?.toLowerCase();
    if (req.url === "/capture") {
      if (req.headers.origin !== undefined || req.headersDistinct.authorization?.length !== 1 ||
          !matches(req.headers.authorization, "Bearer " + captureKey)) return send(403);
      if (type !== "application/json") return send(415);
      const body = await readBody(req);
      if (body === null) return send(413);
      const payload = message.safeParse(JSON.parse(body));
      if (!payload.success) return send(400);
      capture(payload.data);
      return send(204);
    }
    if (req.headers.origin !== origin) return send(403);
    if (type !== "application/x-www-form-urlencoded") return send(415);
    const body = await readBody(req);
    if (body === null) return send(413);
    const form = new URLSearchParams(body);
    if (form.size !== 1 || !matches(form.get("key") ?? undefined, viewerKey)) return send(403, unlock(true));
    const messages = Array.from(inbox.values(), ({ html }) => html).reverse().join("");
    return send(200, page(`<p>Each address shows its latest sign-in and verification codes for five minutes.</p>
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
