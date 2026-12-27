import { isIP } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import nodemailer from "nodemailer";
import { z } from "zod";
import { hostedOrigin, type Enrollment } from "./hosted-policy.ts";
import { MailDeferred, reserveMail, type MailPurpose } from "./mail-budget.ts";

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
  recipients: recipientList.optional(),
});

export type SmtpSettings = z.infer<typeof settingsSchema> & {
  recipients: string[];
  hosted?: { enrollment: Enrollment["mode"]; origin: typeof hostedOrigin };
};

export function readSmtpSettings(env: Readonly<Record<string, string | undefined>>, enrollment?: Enrollment["mode"]): SmtpSettings {
  const parsed = settingsSchema.safeParse({
    host: env.SMTP_HOST, port: env.SMTP_PORT, user: env.SMTP_USER,
    password: env.SMTP_PASSWORD, from: env.SMTP_FROM, recipients: env.SMTP_RECIPIENTS,
  });
  if (!parsed.success || (!parsed.data.recipients && enrollment !== "public" && enrollment !== "closed") ||
      (enrollment !== undefined && env.NUTSHELL_ORIGIN !== hostedOrigin)) throw new Error("Invalid SMTP settings.");
  const settings = { ...parsed.data, recipients: parsed.data.recipients ?? [] };
  return enrollment === undefined ? settings : { ...settings, hosted: { enrollment, origin: hostedOrigin } };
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

export async function sendSmtp(settings: SmtpSettings, message: z.input<typeof messageSchema>,
  purpose?: MailPurpose, db?: NodePgDatabase): Promise<void> {
  const parsed = messageSchema.safeParse(message);
  if (!parsed.success) throw new Error("Invalid SMTP message.");
  const { email, subject, text, html, id } = parsed.data;
  const { from, hosted } = settings;
  // Private review always requires an explicit recipient. Hosted resets and
  // tasks recheck a verified user even if enrollment has since been closed.
  const listed = settings.recipients.includes(email);
  if (!hosted ? !listed : (!db || !purpose || (purpose === "task") !== !!id ||
      (hosted.enrollment !== "public" && !listed && purpose !== "reset" && purpose !== "task"))) {
    throw new Error("Invalid SMTP message.");
  }
  // Build a public error outside the transport. Its cause must never include
  // database parameters, SMTP diagnostics, a recipient or message content.
  const failure = new Error("SMTP delivery failed.");
  try {
    // The worker owns task retries. Only retry a hosted account link once,
    // on an explicit transient SMTP rejection, within the same request.
    for (let retry = false; ; retry = true) {
      const receipt = hosted ? await reserveMail(db!, purpose!, email, settings.password, id ?? text) : undefined;
      if (receipt === null) return;
      try {
        const result = await transport(settings).sendMail({
          envelope: { from, to: [email] }, from: { name: "Nutshell", address: from }, to: email,
          subject, text, html, messageId: id ? `<${id}@${from.split("@")[1]}>` : undefined,
          headers: receipt ? { "Resend-Idempotency-Key": receipt.deliveryKey } : undefined,
          signal: AbortSignal.timeout(6000),
        });
        if (result.accepted.length !== 1 || result.accepted[0] !== email || result.rejected.length ||
          !/^250(?:[ -]|$)/u.test(result.response)) throw new Error();
      } catch (error) {
        await receipt?.settle("failed");
        if (!receipt || retry || id || !(error instanceof Error) || !("responseCode" in error) ||
            typeof error.responseCode !== "number" || error.responseCode < 400 || error.responseCode >= 500) throw error;
        await delay(500);
        continue;
      }
      await receipt?.settle("accepted");
      return;
    }
  } catch (error) {
    if (error instanceof MailDeferred) throw error;
    throw failure;
  }
}
