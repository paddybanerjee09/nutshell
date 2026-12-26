import type { AgentEvidence } from "@nutshell/core/snapshot";
import type { VisualEntry, VisualHistory, VisualState } from "@nutshell/core/visual-history";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AgentCredentials } from "../agent-credentials";
import { baseline, commitUrl, entityStates, githubRepositoryUrl, latestVisualCounts } from "./visual-state";
import { appendEarlier } from "./workspace-history";
import { VisualComparison } from "./workspace-visuals";

const source = { repositoryId: "53", repositoryName: "review/project" };
const evidence: AgentEvidence = {
  kind: "screenshot", asset_id: "asset_calendar", capture_ref: "calendar", agent_id: "36f61c52-6121-418b-8db0-b720b9f516eb",
  sha256: "a".repeat(64), source_revision: "b".repeat(40), source_digest: "c".repeat(64),
  state: "Month", route: "/calendar", viewport: { width: 1440, height: 900 }, environment: "local",
  captured_at: "2026-12-26T05:00:00Z", entity_id: "calendar", method: "browser",
};
const after: VisualState = { evidence, status: "matched", agentName: "Calendar upkeep" };

function event(id: string, visuals: VisualState[] = [after]): VisualEntry {
  return {
    id, visuals, precedingGaps: [], sourceRevision: id.repeat(40), observedAt: "2026-12-26T05:00:00Z",
    entities: [{ id: "calendar", title: "Calendar", kind: "screen" }],
    change: {
      schema_version: 1, id, entity_ids: ["calendar"], change_type: "changed", summary: "Calendar layout " + id,
      product_impact: "user_visible", rationale: "More room for dates", technical_summary: "Resize the rows",
      memory_paths: [], evidence: visuals.map(state => state.evidence),
    },
  };
}

const current = event("e");
const first = event("d", [{ ...after, evidence: { ...evidence, asset_id: "asset_original" } }]);

function markup(entry: VisualEntry, entries = [entry]) {
  return renderToStaticMarkup(<VisualComparison source={source} entry={entry} entries={entries}
    entityId="calendar" truncated={false} onSelect={() => {}} />);
}

describe("connected visual history", () => {
  it("compares distinct indexed changes through authorized local image URLs and links capture revisions independently", () => {
    const html = markup(current, [current, first]);
    expect(html).toContain("Enlarge Before · Month · /calendar");
    expect(html).toContain("Enlarge After · Month · /calendar");
    expect(html).toContain('src="/api/repos/53/evidence/asset_original?size=thumbnail"');
    expect(html).toContain('src="/api/repos/53/evidence/asset_calendar?size=thumbnail"');
    expect(html).not.toMatch(/\/evidence\/asset_\w+"/u);
    expect(html).toContain("https://github.com/review/project/commit/" + evidence.source_revision);
    expect(html).toContain("Calendar upkeep");
    expect(html).not.toMatch(/fixture|_next\/image|\bscreenshots\//iu);
  });

  it("distinguishes a first appearance, a bounded history and explicit nonvisual work", () => {
    expect(markup(first)).toContain("First recorded appearance");
    expect(baseline([first], first, after, true)).toEqual({ reason: "No earlier baseline in the loaded history." });
    const backend = event("a", []);
    expect(markup(backend)).toContain("No visual evidence");
    backend.change.nonvisual_reason = "Indexing worker only";
    const html = markup(backend);
    expect(html).toContain("Nonvisual change");
    expect(html).toContain("Indexing worker only");
    expect(html).not.toMatch(/<img|First recorded/);
    expect(baseline([current, backend, first], current, after, false)).toMatchObject({ entry: first });
  });

  it("never substitutes an older image for a missing, ambiguous, stale or unavailable baseline", () => {
    const stale: VisualState = { ...after, status: "stale" };
    for (const visuals of [[], [stale], [after, after], [{ ...after, status: "unavailable" as const }]]) {
      expect(baseline([current, event("c", visuals), first], current, after, false)).toHaveProperty("reason");
    }
    expect(baseline([current, { ...first, sourceRevision: current.sourceRevision }], current, after, false)).toHaveProperty("reason");
    expect(markup(event("d", [stale]))).toContain("Stale capture");
    const unavailable = markup(event("c", [{ ...after, status: "unavailable" }]));
    expect(unavailable).toContain("Evidence unavailable");
    expect(unavailable).not.toMatch(/<img|First recorded/);
  });

  it("never bridges a missed source update even across a subsequent nonvisual declaration", () => {
    const repaired = { ...current, precedingGaps: ["calendar"] };
    expect(markup(repaired, [repaired, first])).toContain("No reliable baseline");
    const internal = event("c", []);
    internal.precedingGaps = ["calendar"];
    internal.change.nonvisual_reason = "Reminder service";
    expect(markup(current, [current, internal, first])).toContain("No reliable baseline");
    const next = event("f");
    expect(baseline([next, repaired, first], next, after, false)).toMatchObject({ entry: repaired });
  });

  it("requires matching scene, state, size, environment, method and entity", () => {
    for (const change of [{ route: "/day" }, { state: "Week" }, { viewport: { width: 1440, height: 800 } },
      { environment: "other" }, { method: "import" as const }, { entity_id: "settings" }]) {
      const older = event("b", [{ ...after, evidence: { ...evidence, ...change } }]);
      expect(baseline([current, older], current, after, false)).toHaveProperty("reason");
    }
  });

  it("renders a keyboard-selectable state list and only loads the inspected image on a dense change", () => {
    const many = event("a", Array.from({ length: 16 }, (_, i) => ({
      ...after, evidence: { ...evidence, state: "Day " + i, asset_id: "asset_day_" + i, entity_id: i ? "calendar" : "other" },
    })));
    expect(entityStates(many, "calendar")).toHaveLength(15);
    const html = markup(many);
    expect(html).toContain("Visual state");
    expect(html.match(/<option /gu)).toHaveLength(15);
    expect(html.match(/<img /gu)).toHaveLength(1);
    expect(html).toContain('src="/api/repos/53/evidence/asset_day_1?size=thumbnail"');
    expect(html).not.toContain("asset_day_0");
  });

  it("never derives a navigation URL from an arbitrary repository path or revision", () => {
    for (const name of ["user:password@domain/repo", "https://other.invalid", "org/../folder", "x/.", "foo/bar?query", "a/b#token"]) {
      expect(githubRepositoryUrl(name)).toBeNull();
    }
    expect(commitUrl(source.repositoryName, "../org")).toBeNull();
  });

  it("retains the latest visual status even when older pages include matched captures", () => {
    const page: VisualHistory = { status: "current", missingUpdates: [], repositoryName: source.repositoryName, revision: current.sourceRevision,
      entries: [event("f", []), current], truncated: true };
    const older = { ...page, entries: [current, first], truncated: false };
    const all = appendEarlier(page, older);
    expect(all?.entries.map(item => item.id)).toEqual(["f", "e", "d"]);
    expect(all?.truncated).toBe(false);
    expect(latestVisualCounts(all!.entries).get("calendar")).toBe(0);
    expect(latestVisualCounts([current, first]).get("calendar")).toBe(1);
    expect(latestVisualCounts([current, first], ["calendar"]).get("calendar")).toBe(0);
    expect(latestVisualCounts([current, first], null).size).toBe(0);
    expect(appendEarlier(page, page)).toBeNull();
    expect(appendEarlier(page, { ...older, revision: first.sourceRevision })).toBeNull();
    expect(appendEarlier(page, { ...older, repositoryName: "another/project" })).toBeNull();
  });

  it("renders no token or pending content in the initial Owner response", () => {
    const html = renderToStaticMarkup(<AgentCredentials {...source} sessionRef={"a".repeat(43)} />);
    expect(html).toContain("Agent credentials");
    expect(html).toContain("Create credential");
    expect(html).toContain("Valid for (days)");
    expect(html).not.toMatch(/Agent token|<img|NUTSHELL_AGENT_TOKEN|Pending uploads/u);
  });
});
