import { agentSourceDigest } from "@nutshell/core/agent-source";
import { MappingLimit, mapRepositoryPaths } from "@nutshell/core/change-validation";
import type { RepositoryChange, RepositoryProjection } from "@nutshell/core/snapshot";

export type SourceObject = { path: string; mode: string; sha: string };
export type MappedSource = { id: string; digest: string; gap: boolean };

// Track source identity separately from accepted events. An unrecorded edit
// must not mutate history or inherit the previous capture as today's preview.
export function reconcileMappedSources(
  snapshot: RepositoryProjection, inventory: readonly SourceObject[] | undefined,
  prior: readonly MappedSource[] | null | undefined, introduced: readonly RepositoryChange[],
): MappedSource[] | null {
  if (!inventory) return null;
  const previous = new Map(prior?.map(row => [row.id, row]));
  const covered = new Set(introduced.flatMap(change => change.entity_ids));
  const sources = inventory.filter(file => !file.path.startsWith(".nutshell/") && !file.path.startsWith("nutshell-vault/"));
  const grouped = new Map<string, SourceObject[]>();
  // Use the same bounded literal/glob matching as proposal validation. Mapping
  // exhaustion withholds previews without blocking an otherwise valid index.
  let mappings;
  try {
    mappings = mapRepositoryPaths(sources.map(file => file.path), snapshot);
  } catch (error) {
    if (!(error instanceof MappingLimit)) throw error;
    return null;
  }
  for (const [i, mapping] of mappings.entries()) {
    for (const id of mapping.entityIds) {
      const group = grouped.get(id);
      if (group) group.push(sources[i]!);
      else grouped.set(id, [sources[i]!]);
    }
  }
  return snapshot.entities.map(entity => {
    const old = previous.get(entity.id);
    const digest = agentSourceDigest(grouped.get(entity.id) ?? []);
    // Only undefined is the first publication. An empty previous map could
    // have removed a historically captured entity that has since returned.
    const changed = old ? old.gap || old.digest !== digest : prior !== undefined;
    return { id: entity.id, digest, gap: changed && !covered.has(entity.id) };
  });
}

export function comparisonGaps(prior: readonly MappedSource[] | null | undefined, accepted: Iterable<RepositoryChange>) {
  const gaps = new Set<string>();
  if (prior === undefined) return gaps;
  const continuous = new Set(prior?.filter(row => !row.gap).map(row => row.id));
  for (const change of accepted) {
    for (const id of change.entity_ids) if (!continuous.has(id)) gaps.add(id);
  }
  return gaps;
}
