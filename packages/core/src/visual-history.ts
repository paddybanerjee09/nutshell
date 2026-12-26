import type { RepositoryChange } from "./repo-snapshot.ts";

export type VisualState = {
  evidence: RepositoryChange["evidence"][number];
  status: "matched" | "stale" | "unverified" | "unavailable";
  agentName: string | null;
};
export type VisualEntry = {
  precedingGaps: string[];
  id: string;
  sourceRevision: string;
  observedAt: string;
  entities: { id: string; title: string; kind: string }[];
  change: RepositoryChange;
  visuals: VisualState[];
};
export type VisualHistory = {
  /** Indexed entities needing source review. Null means the comparison is unavailable. */
  missingUpdates: string[] | null;
  status: "pending" | "current" | "stale" | "invalid";
  revision: string | null;
  repositoryName: string;
  entries: VisualEntry[];
  truncated: boolean;
};
