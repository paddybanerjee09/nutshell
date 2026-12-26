import type { RepositoryChange } from "./repo-snapshot.ts";

export type VisualState = {
  evidence: RepositoryChange["evidence"][number];
  status: "matched" | "stale" | "unverified" | "unavailable";
  agentName: string | null;
};
export type VisualEntry = {
  id: string;
  sourceRevision: string;
  observedAt: string;
  entities: { id: string; title: string; kind: string }[];
  change: RepositoryChange;
  visuals: VisualState[];
};
export type VisualHistory = {
  status: "pending" | "current" | "stale" | "invalid";
  revision: string | null;
  repositoryName: string;
  entries: VisualEntry[];
  truncated: boolean;
};
