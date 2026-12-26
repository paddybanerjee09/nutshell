import { isIP } from "node:net";
import nodemailer from "nodemailer";
import { z } from "zod";

const address = z.email().max(254).toLowerCase().refine(value => !value.endsWith("@github.nutshell.invalid"));
const singleLine = z.string().min(1).max(1024).regex(/^[^\p{Cc}\p{Zl}\p{Zp}]+$/u).refine(value => value.trim() === value);
const recipientList = z.string().min(1).max(12_800).regex(/^[^\p{Cc}\p{Zl}\p{Zp}]+$/u)
  .transform(value => value.split(",").map(part => part.trim()))
  .pipe(z.array(address).min(1).max(50).refine(values => new Set(values).size === values.length));

const settingsSchema = z.object({
  host: z.hostname().max(253).toLowerCase().refine(host => host.includes(".") && !isIP(host)),
  port: z.enum(["465", "587"]).transform(port => port === "465" ? 465 as const : 587 as const),
  user: singleLine,
  password: singleLine,
  from: address,
  recipients: recipientList,
});

export type SmtpSettings = z.infer<typeof settingsSchema>;

export function readSmtpSettings(env: Readonly<Record<string, string | undefined>>): SmtpSettings {
  const parsed = settingsSchema.safeParse({
    host: env.SMTP_HOST, port: env.SMTP_PORT, user: env.SMTP_USER,
    password: env.SMTP_PASSWORD, from: env.SMTP_FROM, recipients: env.SMTP_RECIPIENTS,
  });
  if (!parsed.success) throw new Error("Invalid SMTP settings.");
  return parsed.data;
}

const messageSchema = z.strictObject({
  email: address, subject: singleLine.max(256), text: z.string().min(1).max(32_768),
  html: z.string().min(1).max(32_768), id: z.uuid().toLowerCase().optional(),
});

function transport({ host, port, user, password }: SmtpSettings) {
  return nodemailer.createTransport({
    host, port, secure: port === 465, requireTLS: port !== 465, forceAuth: true,
    tls: { servername: host, minVersion: "TLSv1.2", rejectUnauthorized: true },
    auth: { user, pass: password }, logger: false, debug: false,
    disableFileAccess: true, disableUrlAccess: true,
    dnsTimeout: 3000, connectionTimeout: 4000, greetingTimeout: 4000, socketTimeout: 5000,
  });
}

export async function verifySmtp(settings: SmtpSettings): Promise<void> {
  try {
    if (!await transport(settings).verify()) throw new Error();
  } catch {
    throw new Error("SMTP verification failed.");
  }
}

export async function sendSmtp(settings: SmtpSettings, message: z.input<typeof messageSchema>): Promise<void> {
  const parsed = messageSchema.safeParse(message);
  if (!parsed.success || !settings.recipients.includes(parsed.data.email)) throw new Error("Invalid SMTP message.");
  const { email, subject, text, html, id } = parsed.data;
  const { from } = settings;
  try {
    // Task retries keep the same Message-ID. An SMTP acknowledgement is not proof of inbox delivery.
    const result = await transport(settings).sendMail({
      envelope: { from, to: [email] }, from: { name: "Nutshell", address: from }, to: email,
      subject, text, html, messageId: id ? `<${id}@${from.split("@")[1]}>` : undefined,
      signal: AbortSignal.timeout(6000),
    });
    if (result.accepted.length !== 1 || result.accepted[0] !== email || result.rejected.length ||
      !/^250(?:[ -]|$)/u.test(result.response)) throw new Error();
  } catch {
    // Provider diagnostics may contain a recipient, account details or message content.
    throw new Error("SMTP delivery failed.");
  }
}
