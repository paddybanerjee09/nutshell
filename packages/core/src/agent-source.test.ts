import { describe, expect, it } from "vitest";
import { agentSourceDigest } from "./agent-source.ts";
import { agentCaptureSchema, agentEvidenceSchema, repositoryChangeSchema } from "./repo-snapshot.ts";

const file = { path: "src/calendar.ts", mode: "100644", sha: "a".repeat(40) };
const image = {
  kind: "screenshot", asset_id: "asset_week", capture_ref: "capture_week", agent_id: "1275173f-4ab4-4970-9674-41c57ce939fd",
  entity_id: "calendar", source_revision: "a".repeat(40), source_digest: agentSourceDigest([file]), sha256: "b".repeat(64),
  route: "/calendar", state: "Week", environment: "local", captured_at: "2026-12-25T21:00:00.000Z",
  viewport: { width: 1280, height: 720 }, method: "browser",
};
const change = {
  schema_version: 1, id: "week_layout", entity_ids: ["calendar"], summary: "Group events by weekday.",
  change_type: "changed", product_impact: "user_visible", rationale: "Keep related events together.",
  technical_summary: "Group event cards in a single weekday column.", memory_paths: [], evidence: [image],
};

describe("agent capture provenance", () => {
  it("matches across metadata commits and tree ordering while detecting source changes", () => {
    const other = { ...file, path: "src/events.ts" };
    const digest = agentSourceDigest([file, other]);
    expect(agentSourceDigest([other, file, { ...file, path: "nutshell-vault/_INDEX.md" },
      { ...file, path: ".nutshell/changes/one.json" }])).toBe(digest);
    for (const patch of [{ sha: "b".repeat(40) }, { mode: "100755" }, { path: "calendar.ts" }]) {
      expect(agentSourceDigest([other, { ...file, ...patch }])).not.toBe(digest);
    }
    expect(agentSourceDigest([file])).not.toBe(digest);
    expect(() => agentSourceDigest([file, file])).toThrow();
  });

  it("accepts distinct views while refusing duplicate states and unrelated entities", () => {
    const input = { ...change, evidence: [image, { ...image, state: "Day", method: "import" }] };
    expect(repositoryChangeSchema.parse(input)).toEqual(input);
    expect(repositoryChangeSchema.safeParse({ ...change, evidence: [image, image] }).success).toBe(false);
    expect(repositoryChangeSchema.safeParse({ ...change, entity_ids: ["other"] }).success).toBe(false);
  });

  it("keeps nonvisual declarations separate from evidence and supports older screenshots", () => {
    const nonvisual_reason = "Only the reminder job changed.";
    expect(repositoryChangeSchema.safeParse({ ...change, nonvisual_reason }).success).toBe(false);
    expect(repositoryChangeSchema.safeParse({ ...change, nonvisual_reason, evidence: [] }).success).toBe(true);
    const { kind, asset_id, source_revision, route, state, environment, captured_at, viewport } = image;
    expect(repositoryChangeSchema.safeParse({ ...change, evidence: [
      { kind, asset_id, source_revision, route, state, environment, captured_at, viewport },
    ] }).success).toBe(true);
  });

  it("rejects mixed credential fields, URL data, unbounded rasters and malformed digests", () => {
    expect(agentCaptureSchema.safeParse(image).success).toBe(false);
    for (const patch of [{ token: "private" }, { route: "/login?token=test" }, { viewport: { width: 4096, height: 4096 } },
      { source_revision: "0".repeat(40) }, { source_digest: "abc" }, { state: "\0" }, { agent_id: "unknown" }]) {
      expect(agentEvidenceSchema.safeParse({ ...image, ...patch }).success).toBe(false);
    }
  });
});
