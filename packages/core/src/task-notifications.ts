import { z } from "zod";

export const taskEventKinds = ["assigned", "unassigned", "deadline", "due-soon", "overdue", "blocked", "status", "completed", "deleted"] as const;
export type TaskEventKind = typeof taskEventKinds[number];
export const taskLabels: Record<TaskEventKind, string> = {
  assigned: "Task assigned to you", unassigned: "Task no longer assigned to you", deadline: "Deadline changed",
  "due-soon": "Task due tomorrow", overdue: "Task overdue", blocked: "Blocker updated",
  status: "Task status changed", completed: "Task completed", deleted: "Task deleted",
};
export const mailStates = ["queued", "captured", "accepted", "failed", "cancelled", "off", "unverified"] as const;
export const notificationCursorSchema = z.string().regex(/^[A-Za-z0-9_-]{1,150}$/u);
export const notificationCommandSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("read"), id: z.uuid() }),
  z.strictObject({ action: z.literal("read-all") }),
  z.strictObject({ action: z.literal("retry"), id: z.uuid() }),
  z.strictObject({ action: z.literal("preferences"), email: z.boolean(), reminders: z.boolean() }),
]);
export type NotificationCommand = z.infer<typeof notificationCommandSchema>;
export type TaskInbox = {
  repositoryName: string;
  sessionRef: string;
  unread: number;
  next: string | null;
  timeZone: string;
  emailVerified: boolean;
  preferences: { email: boolean; reminders: boolean };
  entries: {
    id: string; kind: TaskEventKind; createdAt: string; read: boolean; taskId: string;
    title: string | null; mail: typeof mailStates[number];
  }[];
};

export function taskPath(repositoryId: string, taskId: string) {
  if (!/^[1-9]\d{0,15}$/u.test(repositoryId) || !Number.isSafeInteger(Number(repositoryId)) || !z.uuid().safeParse(taskId).success) {
    throw new Error("Invalid task destination.");
  }
  return "/app/repos/" + repositoryId + "/workspace?task=" + taskId;
}
