import { projectRepositoryTree, type RepositoryChange, type RepositoryProjection } from "@nutshell/core/snapshot";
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
  for (const [i, { revision, tree, merge }] of observations.entries()) {
    const projection = projectRepositoryTree(new Map(tree.files.map(({ path, body }) => [path, body])),
      previous === undefined && !known.size ? undefined : { acceptedChanges: known });
    const next = observations[i + 1];
    if (!projection.ok) {
      // An incomplete intermediate commit cannot poison a later valid head
      // or serve as a before image. Never accept a transient record that has
      // vanished or been rewritten by the time the head is observed.
      if (next) {
        mapped = null;
        continue;
      }
      if (publications.length) return projectHistory(head, null, accepted, previous);
      const history = projection.issues.some(issue => issue.code === "change-removed" || issue.code === "change-rewritten");
      return { ok: false, failureCode: history ? "invalid_history" : "invalid_tree" };
    }
    const { snapshot } = projection;
    const introduced = snapshot.changes.filter(change => !known.has(change.id));
    // Agents commit the implementation, then attach metadata for that exact
    // source tree. Do not invent a missed update between those two commits.
    // An independent merge or different source tree remains a real boundary.
    if (next && !merge && !introduced.length && tree.sourceDigest && tree.sourceDigest === next.tree.sourceDigest) continue;
    const gaps = comparisonGaps(mapped, known.values());
    mapped = reconcileMappedSources(snapshot, tree.sources, mapped, introduced);
    if (next && !introduced.length) continue;
    const changes = introduced.map(payload => {
      known.set(payload.id, payload);
      return { payload, precedingGaps: payload.entity_ids.filter(id => gaps.has(id)) };
    });
    publications.push({ revision, sourceDigest: tree.sourceDigest ?? null, snapshot, changes });
  }
  return { ok: true, publications, mappedSources: mapped ? [...mapped] : null };
}
