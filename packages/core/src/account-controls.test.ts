import { expect, test } from "vitest";
import { accountCommandSchema } from "./account-controls.ts";

test("keeps profile, verification, session management and unlinking separate", () => {
  const profile = { action: "profile", name: "  Studio  ", timeZone: "America/Toronto" };
  expect(accountCommandSchema.parse(profile)).toEqual({ ...profile, name: "Studio" });
  const email = { action: "send-code", email: "Owner@example.test" };
  expect(accountCommandSchema.parse(email)).toEqual({ ...email, email: "owner@example.test" });
  for (const command of [
    { ...profile, timeZone: "UTC-3" }, { ...profile, name: "x\r\ny" }, { ...profile, email: email.email },
    { ...email, userId: "another" }, { ...email, email: "github-71@GitHub.nutshell.invalid" },
    { ...email, action: "verify-email", code: "12" }, { action: "revoke-session", token: "raw" },
    { action: "unlink", githubId: "12" }, { action: "unlink", githubId: "12", leaveCount: -1 },
  ]) expect(accountCommandSchema.safeParse(command).success).toBe(false);
});
