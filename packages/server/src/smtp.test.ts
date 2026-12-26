import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { createSecureContext, TLSSocket } from "node:tls";
import nodemailer, { type SMTPTransportOptions } from "nodemailer";
import { afterEach, expect, test, vi } from "vitest";
import { readSmtpSettings, sendSmtp, verifySmtp } from "./smtp.ts";

const env = {
  SMTP_HOST: "smtp.example.test", SMTP_PORT: "465", SMTP_FROM: "mail@example.test",
  SMTP_USER: "admin", SMTP_PASSWORD: "synthetic password", SMTP_RECIPIENTS: "Reader@EXAMPLE.test, partner@example.test",
};
const settings = readSmtpSettings(env);
const mail = {
  id: randomUUID(), email: "Reader@example.test", subject: "A task in Nutshell",
  text: "Open the task.", html: "<p>Open the task.</p>",
};
const createTransport = nodemailer.createTransport;

afterEach(() => vi.restoreAllMocks());

test("requires explicit SMTP settings and a bounded list of distinct mailboxes", () => {
  expect(settings.recipients).toEqual(["reader@example.test", "partner@example.test"]);
  for (const key of Object.keys(env)) {
    expect(() => readSmtpSettings({ ...env, [key]: "" })).toThrow(/^Invalid SMTP settings\.$/u);
  }
  for (const invalid of [
    { SMTP_HOST: "https://mail.example.test" }, { SMTP_HOST: "localhost" }, { SMTP_HOST: "127.0.0.1" },
    { SMTP_PORT: "25" }, { SMTP_PORT: "465junk" }, { SMTP_USER: "foo\r\nbar" }, { SMTP_PASSWORD: "  " },
    { SMTP_FROM: "Alias <name@example.test>" }, { SMTP_FROM: "a@example.test,b@example.test" },
    { SMTP_RECIPIENTS: "a@example.test, A@EXAMPLE.TEST" }, { SMTP_RECIPIENTS: "user@example.test," },
    { SMTP_RECIPIENTS: "a@github.nutshell.invalid" }, { SMTP_RECIPIENTS: "*@example.test" },
    { SMTP_RECIPIENTS: "a@example.test,\rb@example.test" },
    { SMTP_RECIPIENTS: Array.from({ length: 51 }, (_, i) => "user" + i + "@example.test").join(",") },
  ]) expect(() => readSmtpSettings({ ...env, ...invalid })).toThrow(/^Invalid SMTP settings\.$/u);
});

test("rejects extra headers, resource paths, additional and unlisted recipients before connecting", async () => {
  const connect = vi.spyOn(nodemailer, "createTransport").mockImplementation(() => { throw new Error(); });
  for (const invalid of [
    { email: "reader+other@example.test" }, { email: "reader@example.test,other@example.test" },
    { subject: "Task\r\nBcc: outside@example.test" }, { id: "<injected>" }, { email: "outside@example.test" },
    { attachments: [{ path: "file:///private" }] }, { bcc: "outside@example.test" }, { auth: env },
  ]) await expect(sendSmtp(settings, { ...mail, ...invalid })).rejects.toThrow(/^Invalid SMTP message\.$/u);
  expect(connect).not.toHaveBeenCalled();
});

test("requires a positive acknowledgement for exactly the approved recipient", async () => {
  const fake = createTransport({ host: "127.0.0.1" });
  vi.spyOn(nodemailer, "createTransport").mockReturnValue(fake);
  const send = vi.fn<() => Promise<unknown>>();
  Object.assign(fake, { sendMail: send });
  for (const result of [
    { accepted: [] }, { accepted: ["other@example.test"] }, { accepted: ["reader@example.test", "other@example.test"] },
    { rejected: ["reader@example.test"] }, { response: "550 user unknown" },
  ]) {
    send.mockResolvedValueOnce({ accepted: ["reader@example.test"], rejected: [], response: "250 OK", ...result });
    await expect(sendSmtp(settings, mail)).rejects.toThrow(/^SMTP delivery failed\.$/u);
  }
  expect(send).toHaveBeenCalledWith(expect.objectContaining({ signal: expect.any(AbortSignal) }));
});

// Generate a short-lived identity entirely in memory. Only the test client trusts it.
function certificate() {
  const bundled = "C:/Program Files/Git/usr/bin/openssl.exe";
  const binary = process.platform === "win32" && existsSync(bundled) ? bundled : "openssl";
  const pem = execFileSync(binary, ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
    "-subj", "/CN=smtp.example.test", "-addext", "subjectAltName=DNS:smtp.example.test", "-keyout", "-", "-out", "-",
  ], { stdio: ["ignore", "pipe", "pipe"], encoding: "utf8", windowsHide: true, timeout: 15_000 });
  const ca = pem.slice(pem.indexOf("-----BEGIN CERTIFICATE-----"));
  return { ca, secureContext: createSecureContext({ cert: ca, key: pem }) };
}

test("authenticates over TLS and STARTTLS on loopback and refuses a downgrade or an untrusted certificate", async () => {
  const { ca, secureContext } = certificate();
  const sockets = new Set<Socket>();
  const envelopes: string[] = [];
  const messages: string[] = [];
  let implicit = true;
  let offerTls = true;
  let trustCertificate = true;
  let logins = 0;
  let cleartextAuth = false;
  const server = createServer(socket => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => {});
    function upgrade(greet: boolean) {
      const tls = new TLSSocket(socket, { isServer: true, secureContext });
      tls.on("error", () => {});
      tls.once("secure", () => handle(tls, greet));
    }
    function handle(stream: Socket, greet: boolean) {
      let buffer = "";
      let body: string[] | undefined;
      if (greet) stream.write("220 smtp.example.test\r\n");
      stream.on("data", function receive(chunk) {
        buffer += chunk.toString();
        while (buffer.includes("\r\n")) {
          const line = buffer.slice(0, buffer.indexOf("\r\n"));
          buffer = buffer.slice(line.length + 2);
          if (body) {
            if (line !== ".") { body.push(line); continue; }
            messages.push(body.join("\n"));
            body = undefined;
            stream.write("250 Message queued\r\n");
          } else if (line.startsWith("EHLO ")) {
            stream.write("250-smtp.example.test\r\n" + (stream === socket && offerTls ? "250-STARTTLS\r\n" : "") + "250 AUTH PLAIN\r\n");
          } else if (line === "STARTTLS" && offerTls) {
            stream.off("data", receive);
            stream.write("220 Ready\r\n");
            upgrade(false);
            return;
          } else if (line.startsWith("AUTH ")) {
            if (stream === socket) cleartextAuth = true;
            const login = Buffer.from(line.split(" ")[2] ?? "", "base64").toString();
            if (login === "\0admin\0synthetic password") { logins++; stream.write("235 Authenticated\r\n"); }
            else stream.write("535 Private provider detail\r\n");
          } else if (/^(MAIL FROM:|RCPT TO:)/u.test(line)) {
            envelopes.push(line);
            stream.write("250 OK\r\n");
          } else if (line === "DATA") {
            body = [];
            stream.write("354 Begin\r\n");
          } else if (line === "QUIT") stream.end("221 Bye\r\n");
          else stream.write("500 Unavailable\r\n");
        }
      });
    }
    if (implicit) upgrade(true);
    else handle(socket, true);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const bound = server.address();
    if (!bound || typeof bound === "string") throw new Error("No loopback listener.");
    const options: SMTPTransportOptions[] = [];
    vi.spyOn(nodemailer, "createTransport").mockImplementation(input => {
      const config = input as SMTPTransportOptions;
      options.push(config);
      return createTransport({ ...config, host: "127.0.0.1", port: bound.port, tls: {
        ...config.tls, ca: trustCertificate ? ca : undefined,
      } });
    });
    for (const port of ["465", "587"]) {
      implicit = port === "465";
      const selected = readSmtpSettings({ ...env, SMTP_PORT: port });
      await verifySmtp(selected);
      await sendSmtp(selected, mail);
      expect(options.at(-1)).toMatchObject({
        host: env.SMTP_HOST, secure: implicit, requireTLS: !implicit, forceAuth: true,
        tls: { rejectUnauthorized: true, minVersion: "TLSv1.2" }, debug: false, logger: false,
        disableFileAccess: true, disableUrlAccess: true,
      });
    }
    offerTls = false;
    await expect(verifySmtp({ ...settings, port: 587 })).rejects.toThrow(/^SMTP verification failed\.$/u);
    implicit = true;
    trustCertificate = false;
    await expect(sendSmtp(settings, mail)).rejects.toThrow(/^SMTP delivery failed\.$/u);
    trustCertificate = true;
    await expect(verifySmtp({ ...settings, password: "wrong" })).rejects.toThrow(/^SMTP verification failed\.$/u);
    expect(cleartextAuth).toBe(false);
    expect(logins).toBe(4);
    expect(envelopes).toEqual(Array(2).fill(["MAIL FROM:<mail@example.test>", "RCPT TO:<reader@example.test>"]).flat());
    expect(messages).toHaveLength(2);
    for (const body of messages) {
      expect(body).toContain("Message-ID: <" + mail.id + "@example.test>");
      expect(body).toContain("multipart/alternative");
      expect(body).toContain(mail.text);
      expect(body).toContain(mail.html);
    }
  } finally {
    for (const socket of sockets) socket.destroy();
    server.close();
  }
}, 30_000);
