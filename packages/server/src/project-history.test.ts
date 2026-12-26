import { buildRepositorySetupTree } from "@nutshell/core/fixture-setup-tree";
import { agentSourceDigest } from "@nutshell/core/agent-source";
import type { RepositoryChange } from "@nutshell/core/snapshot";
import { expect, test } from "vitest";
import { projectHistory } from "./project-history.ts";

const path = "src/calendar.ts";
const files = buildRepositorySetupTree([{ path, body: "initial" }],
  { name: "Calendar", description: "Calendar workspace", entityId: "calendar" }, "github");
const memoryPath = "nutshell-vault/features/nutshell-setup/CONTEXT.md";
const change = (id: string): RepositoryChange => ({
  schema_version: 1, id, entity_ids: ["calendar"], change_type: "changed", summary: id, product_impact: "user_visible",
  rationale: "See upcoming appointments", technical_summary: "Adjust the calendar layout", memory_paths: [memoryPath], evidence: [],
});
const february = change("february");
const march = change("march");
function observe(commit: string, source: string, ...changes: RepositoryChange[]) {
  const sources = [{ path, mode: "100644", sha: source.repeat(40) }];
  return { revision: commit.repeat(40), tree: { sources, sourceDigest: agentSourceDigest(sources), files: [
    ...files.map(file => file.path === memoryPath ? { path: file.path, body: file.body + "\nCalendar " + source } : file),
    ...changes.map(record => ({ path: ".nutshell/changes/" + record.id + ".json", body: JSON.stringify(record) })),
  ] } };
}
const start = projectHistory(observe("1", "a"), [], new Map(), undefined);
if (!start.ok) throw new Error("Invalid test setup");
const prior = start.mappedSources;
const accepted = new Map(start.publications[0]!.snapshot.changes.map(record => [record.id, record]));
const before = observe("3", "b", february);
const head = observe("5", "c", february, march);

test("retains each introducing revision, source and original note across two delayed agent changes", () => {
  const plan = projectHistory(head, [observe("2", "b"), before, observe("4", "c", february)], accepted, prior);
  if (!plan.ok) throw new Error(plan.failureCode);
  expect(plan.publications).toHaveLength(2);
  for (const [i, expected] of [before, head].entries()) {
    const publication = plan.publications[i]!;
    expect(publication.revision).toBe(expected.revision);
    expect(publication.sourceDigest).toBe(expected.tree.sourceDigest);
    expect(publication.changes).toEqual([{ payload: i ? march : february, precedingGaps: [] }]);
    expect(publication.snapshot.documents.find(note => note.path === memoryPath)?.markdown).toContain(i ? "Calendar c" : "Calendar b");
  }
  expect(plan.mappedSources?.[0]?.gap).toBe(false);
  expect(accepted.size).toBe(1);
});

test("retains gaps after unrecorded source edits, missing ancestry or an unannotated merge", () => {
  for (const interval of [[observe("2", "d")], null, [{ ...observe("2", "b"), merge: true }]]) {
    const plan = projectHistory(before, interval, accepted, prior);
    expect(plan).toMatchObject({ ok: true, publications: [{ changes: [{ payload: february, precedingGaps: ["calendar"] }] }] });
  }
  expect(projectHistory(observe("6", "d", february), [before], accepted, prior))
    .toMatchObject({ ok: true, mappedSources: [{ id: "calendar", gap: true }] });
});

test("validates corrections in historical order and rejects changes to previously accepted records", () => {
  const correction = { ...march, change_type: "corrected" as const, corrects_change_id: february.id };
  const corrected = observe("6", "c", february, correction);
  expect(projectHistory(corrected, [before], accepted, prior)).toMatchObject({ ok: true });
  expect(projectHistory(corrected, [], accepted, prior)).toEqual({ ok: false, failureCode: "invalid_tree" });
  const rewritten = observe("7", "d", { ...february, summary: "Silent rewrite" });
  const known = new Map(accepted).set(february.id, february);
  expect(projectHistory(rewritten, [head], known, prior)).toEqual({ ok: false, failureCode: "invalid_history" });
});

test("does not expose transient changes or publish a partial invalid history", () => {
  const withdrawn = observe("6", "d", march);
  expect(projectHistory(withdrawn, [before], accepted, prior)).toMatchObject({
    ok: true, publications: [{ revision: withdrawn.revision, changes: [{ payload: march, precedingGaps: ["calendar"] }] }],
  });
  const broken = { ...head, tree: { files: [] } };
  expect(projectHistory(broken, [before], accepted, prior)).toEqual({ ok: false, failureCode: "invalid_tree" });
  expect(projectHistory(head, [broken], accepted, prior)).toMatchObject({ ok: true, publications: [
    { changes: [{ precedingGaps: ["calendar"] }, { precedingGaps: ["calendar"] }] },
  ] });
});

test("a withdrawn intermediate change cannot erase the revision of a surviving record or break its correction", () => {
  const transient = observe("4", "b", february, change("withdrawn"));
  const correction = observe("6", "c", february, { ...march, change_type: "corrected", corrects_change_id: february.id });
  for (const tip of [head, correction]) {
    const plan = projectHistory(tip, [before, transient], accepted, prior);
    expect(plan).toMatchObject({ ok: true, publications: [
      { revision: before.revision, sourceDigest: before.tree.sourceDigest, changes: [{ payload: february }] },
      { revision: tip.revision, changes: [{ payload: { id: "march" }, precedingGaps: ["calendar"] }] },
    ] });
  }
});
