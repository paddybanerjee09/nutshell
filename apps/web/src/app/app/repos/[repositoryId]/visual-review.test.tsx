import type { VisualEntry, VisualReview, VisualState } from "@nutshell/core/visual-history";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { readVisualReview, ReviewResult, VisualReviewPanel } from "./visual-review";

const scope = { repositoryId: "8123", sessionRef: "a".repeat(43) };
const baseRevision = "b".repeat(40);
const headRevision = "d".repeat(40);
const observedAt = "2026-12-26T14:00:00Z";
function entry(id: string, sourceRevision: string): VisualEntry {
  const evidence: VisualState["evidence"] = {
    kind: "screenshot", asset_id: "asset_" + id, capture_ref: "week", agent_id: "36f61c52-6121-418b-8db0-b720b9f516eb",
    sha256: "a".repeat(64), source_revision: "c".repeat(40), source_digest: "e".repeat(64),
    state: "Week", route: "/calendar", viewport: { width: 960, height: 540 }, environment: "local",
    captured_at: observedAt, entity_id: "calendar", method: "browser",
  };
  return {
    id, sourceRevision, observedAt, precedingGaps: [], entities: [],
    visuals: [{ evidence, status: "matched", agentName: "Calendar upkeep" }],
    change: { id, schema_version: 1, entity_ids: ["calendar"], change_type: "changed", product_impact: "user_visible",
      summary: id + " layout", rationale: "Allow more space for events.", technical_summary: "Resize the grid.",
      evidence: [evidence], memory_paths: [] },
  };
}
const proposed = entry("columns", headRevision);
const review: VisualReview = {
  baseRevision, headRevision, pullNumber: 82, proposals: [proposed],
  history: { repositoryName: "studio/calendar", revision: baseRevision, status: "current", missingUpdates: [],
    entries: [entry("agenda", baseRevision)], truncated: false },
};
const render = (data = review) => renderToStaticMarkup(<ReviewResult review={data} repositoryId={scope.repositoryId} />);
const reply = (body: unknown) => Response.json(body, { headers: { "X-Nutshell-Provider": "github" } });

describe("pull request visual review", () => {
  it("starts closed with no credentials, imagery or repository activity in markup", () => {
    const html = renderToStaticMarkup(<VisualReviewPanel {...scope} />);
    expect(html).toContain("Compare a pull request");
    expect(html).toContain("Pull request number");
    expect(html).toContain("Compare changes");
    expect(html).not.toContain(scope.sessionRef);
    expect(html).not.toMatch(/<img|<details[^>]* open|github\.com/u);
  });

  it("distinguishes the unmerged PR head from its indexed baseline and uses private previews", () => {
    const html = render();
    for (const text of ["Unmerged", "https://github.com/studio/calendar/pull/82", baseRevision, headRevision,
      "Enlarge Before", "Enlarge Proposed", "Source matches the PR head.", "Allow more space for events.",
      "/api/repos/8123/evidence/asset_agenda?size=thumbnail", "/api/repos/8123/evidence/asset_columns?size=thumbnail"]) {
      expect(html).toContain(text);
    }
    expect(html).not.toMatch(/deployed|published|matches the indexed revision/iu);
  });

  it("withholds earlier images across gaps, missing baselines and stale proposals", () => {
    const gap = render({ ...review, proposals: [{ ...proposed, precedingGaps: ["calendar"] }] });
    expect(gap).toContain("No reliable baseline");
    expect(gap).toContain("Enlarge Proposed");
    expect(gap).not.toContain("asset_agenda");
    const partial = render({ ...review, history: { ...review.history, entries: [], truncated: true } });
    expect(partial).toContain("No earlier baseline in the loaded history.");
    for (const status of ["stale", "unavailable", "unverified"] as const) {
      const html = render({ ...review, proposals: [{ ...proposed, visuals: [{ ...proposed.visuals[0]!, status }] }] });
      expect(html).toContain("Comparison unavailable");
      expect(html).not.toMatch(/<img|Source matches/u);
    }
  });

  it("shows a nonvisual explanation and loads only the selected comparison", () => {
    const other = entry("backend", headRevision);
    other.change.nonvisual_reason = "Only reminder timing changed.";
    other.change.evidence = [];
    other.visuals = [];
    const html = render({ ...review, proposals: [other, proposed] });
    expect(html).toContain("Only reminder timing changed.");
    expect(html).toContain("Proposed change");
    expect(html).not.toContain("<img");
    expect(render({ ...review, proposals: [] })).toContain("No new change records");
  });

  it("requests just the chosen pull with the current session and refuses invalid numbers", async () => {
    const send = vi.fn<typeof fetch>().mockResolvedValueOnce(reply(review));
    const signal = new AbortController().signal;
    for (const pull of ["0", "01", "1.2", "1&pull=2", "9007199254740992"]) {
      expect(await readVisualReview(scope, pull, signal, send)).toBeNull();
    }
    expect(await readVisualReview({ ...scope, sessionRef: "" }, "82", signal, send)).toBeNull();
    expect(await readVisualReview(scope, "82", signal, send)).toEqual(review);
    expect(send).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledWith("/api/repos/8123/visual-review?pull=82", {
      method: "GET", signal, credentials: "same-origin", cache: "no-store", redirect: "error",
      headers: { "x-nutshell-session": scope.sessionRef },
    });
  });

  it("discards denied, late, incorrectly bound or stale comparisons", async () => {
    for (const response of [Response.json(review, { status: 404 }), Response.json(review), reply({ ...review, pullNumber: 81 }),
      reply({ ...review, baseRevision: headRevision }), reply({ ...review, headRevision: baseRevision }),
      reply({ ...review, history: { ...review.history, status: "stale" } }), reply({ ...review, proposals: [{}] })]) {
      expect(await readVisualReview(scope, "82", new AbortController().signal, async () => response)).toBeNull();
    }
    const controller = new AbortController();
    expect(await readVisualReview(scope, "82", controller.signal, async () => {
      controller.abort();
      return reply(review);
    })).toBeNull();
  });
});
