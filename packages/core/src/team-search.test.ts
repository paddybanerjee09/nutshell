import { describe, expect, it } from "vitest";
import { teamNoteSearchSchema, teamTaskSearchSchema } from "./team-search.ts";

describe("workspace search requests", () => {
  const task = "c5ef035f-6f26-4a43-9ec0-069c1289880e";
  it("keeps literal text and requires the caller's calendar date for relative filters", () => {
    const filters = { status: "in_progress", assignee: "unassigned", deadline: "overdue", today: "2028-02-29" };
    expect(teamTaskSearchSchema.parse({ q: "  75%_done  ", ...filters })).toEqual({ q: "75%_done", ...filters });
    expect(teamTaskSearchSchema.parse({ deadline: "none" })).toEqual({ deadline: "none" });
    expect(teamNoteSearchSchema.parse({ q: "文".repeat(128) }).q).toHaveLength(128);
    for (const invalid of [{ status: "queued" }, { deadline: "upcoming" }, { today: "2028-02-29" },
      { ...filters, today: "2026-02-29" }, { ...filters, today: "0000-01-01" }, { ...filters, deadline: "none" }]) {
      expect(teamTaskSearchSchema.safeParse(invalid).success).toBe(false);
    }
  });

  it("confines notification pins to subsequent unfiltered task pages", () => {
    const pinned = { cursor: "next_page-1", focusTaskId: task };
    expect(teamTaskSearchSchema.parse(pinned)).toEqual(pinned);
    for (const invalid of [{ focusTaskId: task }, { ...pinned, focusTaskId: "unknown" },
      { ...pinned, q: "draft" }, { ...pinned, assignee: "someone" }, { ...pinned, status: "done" }]) {
      expect(teamTaskSearchSchema.safeParse(invalid).success).toBe(false);
    }
    expect(teamNoteSearchSchema.safeParse(pinned).success).toBe(false);
    expect(teamNoteSearchSchema.safeParse({ status: "todo" }).success).toBe(false);
  });

  it("bounds inputs and rejects authority, unsupported operators and malformed strings", () => {
    for (const schema of [teamTaskSearchSchema, teamNoteSearchSchema]) {
      expect(schema.parse({})).toEqual({});
      for (const input of [{ repositoryId: "101" }, { connectionEpoch: 1 }, { viewerId: "owner" }, { limit: 9000 },
        { q: { like: "%" } }, { q: "\0" }, { q: "\ud800" }, { q: "   " }, { q: "a".repeat(129) },
        { cursor: "" }, { cursor: "x".repeat(129) }, { cursor: "bad/format" }]) {
        expect(schema.safeParse(input).success).toBe(false);
      }
    }
  });
});
