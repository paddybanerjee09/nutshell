import { expect, test } from "vitest";
import { accountCommandSchema } from "./account-controls.ts";

test("keeps profile, verification, session management and unlinking separate", () => {
  const profile = { action: "profile", name: "  Studio  ", timeZone: "America/Toronto" };
  expect(accountCommandSchema.parse(profile)).toEqual({ ...profile, name: "Studio" });
  const email = { action: "send-link", email: "Owner@example.test" };
  expect(accountCommandSchema.parse(email)).toEqual({ ...email, email: "owner@example.test" });
  const confirm = { action: "verify-email", token: "x".repeat(43) };
  expect(accountCommandSchema.parse(confirm)).toEqual(confirm);
  for (const command of [
    { ...profile, timeZone: "UTC-3" }, { ...profile, name: "x\r\ny" }, { ...profile, email: email.email },
    { ...email, userId: "another" }, { ...email, email: "github-71@GitHub.nutshell.invalid" },
    { ...confirm, token: "invalid" }, { ...confirm, email: email.email }, { action: "revoke-session", token: "raw" },
    { action: "unlink", githubId: "12" }, { action: "unlink", githubId: "12", leaveCount: -1 },
  ]) expect(accountCommandSchema.safeParse(command).success).toBe(false);
});
