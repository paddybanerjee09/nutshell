import type { VisualEntry, VisualState } from "@nutshell/core/visual-history";

export const visualLabels = {
  matched: "Source matches the indexed revision",
  stale: "Stale capture · source differs",
  unverified: "Source unverified",
  unavailable: "Evidence unavailable",
} as const;

export function entityStates(entry: VisualEntry, entityId?: string) {
  if (!entityId) return entry.visuals;
  return entry.visuals.filter(({ evidence }) => "entity_id" in evidence && evidence.entity_id === entityId);
}

export function latestVisualCounts(entries: VisualEntry[], missingUpdates: string[] | null = []) {
  const counts = new Map<string, number>();
  if (missingUpdates === null) return counts;
  for (const id of missingUpdates) counts.set(id, 0);
  for (const entry of entries) {
    for (const id of entry.change.entity_ids) {
      if (counts.has(id)) continue;
      const count = entityStates(entry, id).filter(state => state.status === "matched").length;
      counts.set(id, count);
    }
  }
  return counts;
}

export function visualCountText(count: number) {
  if (!count) return "No current evidence";
  return count === 1 ? "1 visual state" : count + " visual states";
}

export function stateLabel({ evidence }: VisualState) {
  const { width, height } = evidence.viewport;
  const subject = "entity_id" in evidence ? evidence.entity_id + " · " : "";
  return subject + evidence.state + " · " + evidence.route + " · " + width + " × " + height + " · " + evidence.environment;
}

function matches(a: VisualState["evidence"], b: VisualState["evidence"]) {
  return "entity_id" in a && "entity_id" in b && a.entity_id === b.entity_id &&
    a.method === b.method && a.route === b.route && a.state === b.state && a.environment === b.environment &&
    a.viewport.width === b.viewport.width && a.viewport.height === b.viewport.height;
}

type Baseline = { state: VisualState; entry: VisualEntry } | { reason: string };

// History is newest first. Missing or failed visual changes break continuity.
// Never present an older image as the state of an intervening revision.
export function baseline(entries: VisualEntry[], entry: VisualEntry, after: VisualState, truncated: boolean): Baseline {
  const evidence = after.evidence;
  if (!("entity_id" in evidence) || after.status !== "matched") return { reason: "Comparison unavailable for this capture." };
  const index = entries.findIndex(candidate => candidate.id === entry.id);
  if (index < 0) return { reason: "Change unavailable." };
  const gap = { reason: "No reliable baseline. An intervening revision lacks a verified change record." };
  if (entry.precedingGaps.includes(evidence.entity_id)) return gap;
  for (let i = index + 1; i < entries.length; i++) {
    const previous = entries[i]!;
    if (!previous.change.entity_ids.includes(evidence.entity_id)) continue;
    if (previous.change.nonvisual_reason) {
      if (previous.precedingGaps.includes(evidence.entity_id)) return gap;
      continue;
    }
    if (previous.sourceRevision === entry.sourceRevision) return { reason: "No distinct earlier revision for this change." };
    const candidates = previous.visuals.filter(state => matches(evidence, state.evidence));
    const before = candidates[0];
    if (!before || candidates.length !== 1) return { reason: "No matching baseline on the previous change." };
    if (before.status !== "matched") return { reason: "Baseline unavailable. " + visualLabels[before.status] + "." };
    return { entry: previous, state: before };
  }
  return { reason: truncated ? "No earlier baseline in the loaded history." : "First recorded appearance" };
}

export function githubRepositoryUrl(name: string) {
  const parts = name.split("/");
  if (parts.length !== 2 || !parts.every(part => /^[A-Za-z0-9_.-]+$/u.test(part) && part !== "." && part !== "..")) return null;
  return "https://github.com/" + name;
}

export function commitUrl(repository: string, revision: string) {
  const base = githubRepositoryUrl(repository);
  return base && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/iu.test(revision) ? base + "/commit/" + revision : null;
}
