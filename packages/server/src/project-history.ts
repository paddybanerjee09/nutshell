import { canonicalRepositoryChange, projectRepositoryTree, repositoryChangeSchema,
  type RepositoryChange, type RepositoryProjection } from "@nutshell/core/snapshot";
import { comparisonGaps, reconcileMappedSources, type MappedSource, type SourceObject } from "./mapped-sources.ts";

type Observation = {
  revision: string;
  merge?: boolean;
  tree: {
    files: readonly { path: string; body: string }[];
    sources?: readonly SourceObject[];
    sourceDigest?: string;
  };
};

type Publication = {
  revision: string;
  sourceDigest: string | null;
  snapshot: RepositoryProjection;
  changes: { payload: RepositoryChange; precedingGaps: string[] }[];
};

type HistoryPlan =
  | { ok: true; publications: Publication[]; mappedSources: MappedSource[] | null }
  | { ok: false; failureCode: "invalid_tree" | "invalid_history" };

// Preflight only the final declarations. Full validation happens in order so
// later corrections and archived notes can resolve against their true origins.
function retainedRecords(head: Observation) {
  const records = new Map<string, string>();
  for (const { path, body } of head.tree.files) {
    if (!path.startsWith(".nutshell/changes/")) continue;
    let value: unknown;
    try { value = JSON.parse(body); } catch { continue; }
    const parsed = repositoryChangeSchema.safeParse(value);
    if (parsed.success && path === ".nutshell/changes/" + parsed.data.id + ".json") {
      records.set(parsed.data.id, canonicalRepositoryChange(parsed.data));
    }
  }
  return records;
}

// The caller supplies a verified first-parent interval, oldest first. Plan the
// entire transaction before making any historical row or screenshot visible.
export function projectHistory(
  head: Observation, interval: readonly Observation[] | null, accepted: ReadonlyMap<string, RepositoryChange>,
  previous: readonly MappedSource[] | null | undefined,
): HistoryPlan {
  const known = new Map(accepted);
  const publications: Publication[] = [];
  let mapped = interval === null ? null : previous;
  const observations = [...(interval ?? []), head];
  const retained = interval?.length ? retainedRecords(head) : null;
  for (const [i, { revision, tree, merge }] of observations.entries()) {
    const projection = projectRepositoryTree(new Map(tree.files.map(({ path, body }) => [path, body])),
      previous === undefined && !known.size ? undefined : { acceptedChanges: known });
    const next = observations[i + 1];
    if (!projection.ok) {
      // An incomplete intermediate commit cannot poison a later valid head
      // or serve as a before image.
      if (next) {
        mapped = null;
        continue;
      }
      const history = projection.issues.some(issue => issue.code === "change-removed" || issue.code === "change-rewritten");
      return { ok: false, failureCode: history ? "invalid_history" : "invalid_tree" };
    }
    const { snapshot } = projection;
    const withdrawn = new Set<string>();
    const introduced = snapshot.changes.filter(change => {
      if (known.has(change.id)) return false;
      if (!next || retained?.get(change.id) === canonicalRepositoryChange(change)) return true;
      for (const id of change.entity_ids) withdrawn.add(id);
      return false;
    });
    // Agents commit the implementation, then attach metadata for that exact
    // source tree. Do not invent a missed update between those two commits.
    // An independent merge or different source tree remains a real boundary.
    if (next && !merge && !introduced.length && !withdrawn.size && tree.sourceDigest && tree.sourceDigest === next.tree.sourceDigest) continue;
    const gaps = comparisonGaps(mapped, known.values());
    mapped = reconcileMappedSources(snapshot, tree.sources, mapped, introduced);
    for (const row of mapped ?? []) if (withdrawn.has(row.id)) row.gap = true;
    if (next && !introduced.length) continue;
    const changes = introduced.map(payload => {
      known.set(payload.id, payload);
      return { payload, precedingGaps: payload.entity_ids.filter(id => gaps.has(id)) };
    });
    publications.push({ revision, sourceDigest: tree.sourceDigest ?? null, snapshot, changes });
  }
  return { ok: true, publications, mappedSources: mapped ? [...mapped] : null };
}
