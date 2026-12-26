import { z } from "zod";

export const teamTaskStatuses = ["todo", "in_progress", "blocked", "done"] as const;
export const teamTaskIdSchema = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u, "Use a valid task ID.");
export const teamSearchLimit = 128;

const text = z.string().min(1).max(teamSearchLimit).refine(value => value.isWellFormed() && !value.includes("\0"));
export const teamNoteSearchSchema = z.strictObject({
  q: text.transform(value => value.trim()).pipe(z.string().min(1)).optional(),
  cursor: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/u).optional(),
});

export const teamTaskSearchSchema = teamNoteSearchSchema.extend({
  status: z.enum(teamTaskStatuses).optional(),
  assignee: text.optional(),
  deadline: z.enum(["overdue", "today", "upcoming", "none"]).optional(),
  today: z.iso.date().refine(value => !value.startsWith("0000")).optional(),
  focusTaskId: teamTaskIdSchema.optional(),
}).refine(({ deadline, today }) => Boolean(deadline && deadline !== "none") === Boolean(today),
  "Supply the local calendar date only for relative deadlines.")
  .refine(({ focusTaskId, cursor, q, status, assignee, deadline }) =>
    !focusTaskId || Boolean(cursor && !q && !status && !assignee && !deadline),
  "Continue a linked task only on an unfiltered page.");

export type TeamTaskSearch = z.infer<typeof teamTaskSearchSchema>;
export type TeamNoteSearch = z.infer<typeof teamNoteSearchSchema>;
