import { request } from "node:https";
import { taskEventKinds, taskLabels, taskPath, type TaskEventKind } from "@nutshell/core/task-notifications";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { z } from "zod";
import { sendSmtp, type SmtpSettings } from "./smtp.ts";

export type MailEndpoint = { origin: string; captureKey: string };
export const keyPattern = /^[A-Za-z0-9_-]{32,128}$/u;
export const maxBytes = 2048;
export const timeout = 5000;

export function endpoint({ origin, captureKey }: MailEndpoint) {
  if (/^https:\/\/127\.0\.0\.1:\d{1,5}$/u.test(origin) && keyPattern.test(captureKey)) {
    const url = URL.parse(origin);
    if (url && url.origin === origin && url.port !== "0") return url;
  }
  throw new Error("Invalid local mail configuration.");
}

// All local mail, including account links, uses the same private HTTPS transport.
export async function postReviewCapture(config: MailEndpoint & { ca: string }, body: string): Promise<void> {
  const url = endpoint(config);
  const size = Buffer.byteLength(body);
  if (size > maxBytes || !config.ca?.includes("-----BEGIN CERTIFICATE-----")) throw new Error("Invalid local mail request.");
  const failure = new Error("Local mail capture failed.");
  await new Promise<void>((resolve, reject) => {
    const req = request(new URL("/capture", url), {
      method: "POST", agent: false, ca: config.ca, rejectUnauthorized: true, signal: AbortSignal.timeout(timeout),
      headers: {
        Authorization: "Bearer " + config.captureKey,
        "Content-Type": "application/json", "Content-Length": size,
      },
    }, (response) => {
      // Only the catcher's empty acknowledgement counts. Never follow a redirect.
      if (response.statusCode === 204) resolve();
      else reject(failure);
      response.destroy();
    });
    req.on("error", () => reject(failure));
    req.end(body);
  }).catch(() => { throw failure; });
}

const event = z.strictObject({
  id: z.uuid().toLowerCase(),
  email: z.email().max(254).refine(value => !value.toLowerCase().endsWith("@github.nutshell.invalid")),
  kind: z.enum(taskEventKinds),
  repositoryId: z.string().regex(/^[1-9]\d{0,15}$/u).refine(value => Number.isSafeInteger(Number(value))),
  taskId: z.uuid().toLowerCase(),
});
const descriptions: Record<TaskEventKind, string> = {
  assigned: "You’ve been assigned a task.",
  unassigned: "You’re no longer assigned to a task.",
  deadline: "The deadline for a task has changed.",
  "due-soon": "A task is due tomorrow.",
  overdue: "A task is past its deadline.",
  blocked: "The blocker on a task has changed.",
  status: "The status of a task has changed.",
  completed: "A task was marked complete.",
  deleted: "A task was deleted and can no longer be opened.",
};

function compose({ kind, repositoryId, taskId }: z.infer<typeof event>, origin = "https://127.0.0.1:3443") {
  const subject = taskLabels[kind] + " · Nutshell";
  const intro = descriptions[kind];
  if (kind === "deleted") return { subject, text: intro, html: `<p>${intro}</p>` };
  const href = origin + taskPath(repositoryId, taskId);
  const action = "Open task in Nutshell";
  const access = "Sign in with GitHub to view details. You’ll need current workspace access.";
  const text = [intro, action, href, access].join("\n\n");
  const html = `<p>${intro}</p><a href="${href}" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">${action}</a><p>${access}</p>`;
  return { subject, text, html };
}

// Only the exact two parts produced by the template are safe to display.
// The envelope and event ID stay private to the catcher.
export const taskCapture = event.extend({
  purpose: z.literal("task"), subject: z.string(), html: z.string(), text: z.string(),
}).refine(mail => {
  const expected = compose(mail);
  return mail.subject === expected.subject && mail.html === expected.html && mail.text === expected.text;
}, { when: payload => !payload.issues.length });

export async function sendTaskMail(config: (MailEndpoint & { ca: string }) | SmtpSettings,
  input: z.input<typeof event>, db?: NodePgDatabase): Promise<void | "accepted"> {
  const parsed = event.safeParse(input);
  if (!parsed.success) throw new Error("Invalid local mail request.");
  if ("recipients" in config) {
    const { email, id } = parsed.data;
    await sendSmtp(config, { email, id, ...compose(parsed.data, config.hosted?.origin) }, "task", db);
    return "accepted";
  }
  await postReviewCapture(config, JSON.stringify({ ...parsed.data, purpose: "task", ...compose(parsed.data) }));
}
