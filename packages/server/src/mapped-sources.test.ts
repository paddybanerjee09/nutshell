import { expect, test } from "vitest";
import type { RepositoryChange, RepositoryProjection } from "@nutshell/core/snapshot";
import { comparisonGaps, reconcileMappedSources, type SourceObject } from "./mapped-sources.ts";

const snapshot: RepositoryProjection = {
  config: { schema_version: 1, vault_root: "nutshell-vault", entity_kinds: [], coverage: { include: ["src/**"], exclude: [] } },
  entities: ["calendar", "reminders"].map(id => ({
    schema_version: 1, id, title: id, summary: id, lifecycle: "active", kind: "feature", relations: [], memory_paths: [],
    code_paths: ["src/" + id + "/**", "src/shared.ts"],
  })),
  documents: [], changes: [],
};
const record: RepositoryChange = { schema_version: 1, id: "columns", entity_ids: ["calendar"], change_type: "changed",
  summary: "Group by weekday", product_impact: "user_visible", rationale: "Compare days easily",
  technical_summary: "Render a grid", memory_paths: [], evidence: [] };
const file = (path: string, sha = "a"): SourceObject => ({ path, sha: sha.repeat(40), mode: "100644" });
const screen = file("src/calendar/[id]/view.tsx");
const backend = file("src/reminders/jobs.ts");
const initial = reconcileMappedSources(snapshot, [screen, backend], undefined, [record])!;

test("tracks mapped objects across metadata, missed changes and a later agent repair", () => {
  expect(initial.map(row => row.gap)).toEqual([false, false]);
  expect(reconcileMappedSources(snapshot, [backend, file(".nutshell/entities/calendar.json"), screen], initial, [])).toEqual(initial);
  const next = file(screen.path, "c");
  const gap = reconcileMappedSources(snapshot, [next, backend], initial, [])!;
  expect(gap.map(row => row.gap)).toEqual([true, false]);
  expect(comparisonGaps(gap, [record])).toEqual(new Set(["calendar"]));
  expect(JSON.stringify(gap)).not.toContain(screen.path);
  expect(reconcileMappedSources(snapshot, [next, backend], gap, [{ ...record, entity_ids: ["reminders"] }])).toEqual(gap);
  const repaired = reconcileMappedSources(snapshot, [next, backend], gap, [record])!;
  expect(repaired.map(row => row.gap)).toEqual([false, false]);
  expect(repaired[0]?.digest).toBe(gap[0]?.digest);
  expect(comparisonGaps(repaired, [record]).size).toBe(0);
});

test("does not treat a removed and reintroduced entity as a fresh baseline", () => {
  const prior = reconcileMappedSources({ ...snapshot, entities: [] }, [], initial, []);
  expect(prior).toEqual([]);
  expect(reconcileMappedSources(snapshot, [screen], prior, [])?.[0]?.gap).toBe(true);
  expect(comparisonGaps(prior, [record])).toEqual(new Set(["calendar"]));
  expect(comparisonGaps(null, [record])).toEqual(new Set(["calendar"]));
  expect(comparisonGaps(undefined, [record]).size).toBe(0);
});

test("detects deletion, executable changes, shared code and additions without promoting an unrelated image", () => {
  for (const [tree, expected] of [
    [[screen], [false, true]],
    [[{ ...screen, mode: "100755" }, backend], [true, false]],
    [[screen, backend, file("src/shared.ts")], [true, true]],
    [[screen, backend, file("src/calendar/day.ts")], [true, false]],
    [[screen, backend, file("docs/guide.txt")], [false, false]],
  ] as const) expect(reconcileMappedSources(snapshot, tree, initial, [])?.map(row => row.gap)).toEqual(expected);
});

test("withholds previews for missing, legacy or over-budget inventories", () => {
  expect(reconcileMappedSources(snapshot, undefined, initial, [])).toBeNull();
  expect(reconcileMappedSources(snapshot, [screen, backend], null, [record])?.map(row => row.gap)).toEqual([false, true]);
  const large = { ...snapshot, entities: Array.from({ length: 400 }, (_, i) => ({ ...snapshot.entities[0]!, id: "entity" + i })) };
  const files = Array.from({ length: 4000 }, (_, i) => file("src/calendar/" + i));
  expect(reconcileMappedSources(large, files, [], [])).toBeNull();
});
