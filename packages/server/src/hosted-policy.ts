import { z } from "zod";

export const hostedOrigin = "https://nutshelldev.com";

const policy = z.object({
  mode: z.enum(["closed", "invited", "public"]).default("closed"),
  ownerGitHubId: z.string().regex(/^[1-9]\d{0,15}$/u)
    .refine(id => Number.isSafeInteger(Number(id))).optional(),
});

export type Enrollment = z.infer<typeof policy>;

export function readEnrollment(env: Readonly<Record<string, string | undefined>>): Enrollment {
  if (env.NUTSHELL_ORIGIN !== hostedOrigin) throw new Error("Hosted mode requires the canonical HTTPS origin.");
  const parsed = policy.safeParse({ mode: env.NUTSHELL_ENROLLMENT, ownerGitHubId: env.NUTSHELL_OWNER_GITHUB_ID });
  if (!parsed.success) throw new Error("Check NUTSHELL_ENROLLMENT and NUTSHELL_OWNER_GITHUB_ID.");
  if (parsed.data.mode === "invited" && env.NUTSHELL_HOSTED_MAIL !== "1") {
    throw new Error("Invited enrollment requires hosted mail and SMTP_RECIPIENTS.");
  }
  return parsed.data;
}

// A GitHub grant proves a numeric ID, never ownership of an invited email.
// Invitees verify that address first, then explicitly link a GitHub account.
export function allowNewGitHubAccount(enrollment: Enrollment | undefined, githubId: string) {
  return !enrollment || enrollment.mode === "public" || enrollment.ownerGitHubId === githubId;
}
