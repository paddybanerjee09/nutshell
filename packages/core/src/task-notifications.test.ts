import { expect, it } from "vitest";
import { notificationCommandSchema, notificationCursorSchema, taskEventKinds, taskLabels, taskPath } from "./task-notifications.ts";

const id = "59c3fcab-25cf-4582-8c61-ff741c8ace65";

it("limits links to one positive repository and a single task", () => {
  expect(taskPath("123", id)).toBe("/app/repos/123/workspace?task=" + id);
  for (const repo of ["0", "03", "1e2", "9007199254740993", "//bad.example"]) expect(() => taskPath(repo, id)).toThrow();
  expect(() => taskPath("13", id + "&next=https://bad.example")).toThrow();
});

it("keeps read and retry commands scoped to the caller with no address override", () => {
  for (const action of ["read", "retry"]) {
    expect(notificationCommandSchema.safeParse({ action, id }).success).toBe(true);
    for (const extra of [{ email: "other@example.test" }, { userId: "other" }, { id: "abc" }]) {
      expect(notificationCommandSchema.safeParse({ action, id, ...extra }).success).toBe(false);
    }
  }
  expect(notificationCommandSchema.safeParse({ action: "read-all", id }).success).toBe(false);
  expect(notificationCommandSchema.safeParse({ action: "preferences", email: false, reminders: "false" }).success).toBe(false);
  expect(notificationCursorSchema.safeParse("x".repeat(151)).success).toBe(false);
  expect(Object.keys(taskLabels)).toEqual([...taskEventKinds]);
});
