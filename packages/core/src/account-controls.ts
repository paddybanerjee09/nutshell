import { z } from "zod";

const sessionRef = z.string().regex(/^[0-9a-zA-Z_-]{43}$/u);
const email = z.email().max(254).toLowerCase().refine(value => !value.endsWith("@github.nutshell.invalid"));
const timeZone = z.string().max(80).refine(value => value === "UTC" || Intl.supportedValuesOf("timeZone").includes(value));
export const accountCommandSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("profile"), name: z.string().trim().min(1).max(80)
    .refine(value => value.isWellFormed() && !/[\p{Cc}\p{Cf}]/u.test(value)), timeZone }),
  z.strictObject({ action: z.literal("send-code"), email }),
  z.strictObject({ action: z.literal("verify-email"), email, code: z.string().regex(/^\d{6}$/u) }),
  z.strictObject({ action: z.literal("revoke-session"), ref: sessionRef }),
  z.strictObject({ action: z.literal("revoke-others") }),
  z.strictObject({ action: z.literal("unlink"), githubId: z.string().regex(/^[1-9]\d{0,15}$/u),
    leaveCount: z.int().nonnegative() }),
]);
export type AccountCommand = z.infer<typeof accountCommandSchema>;
export type AccountControls = {
  name: string;
  timeZone: string;
  email: string | null;
  linked: boolean;
  githubId: string | null;
  unlinkBlock: "sign-in" | "email" | "owner" | null;
  leaveCount: number;
  sessions: { ref: string; current: boolean; createdAt: string; expiresAt: string; browser: string }[];
  truncated: boolean;
};
export type AccountStatus = "ok" | "sent" | "invalid" | "conflict" | "denied" | "limited" | "unavailable";
export type AccountResult = { status: AccountStatus; account?: AccountControls };
