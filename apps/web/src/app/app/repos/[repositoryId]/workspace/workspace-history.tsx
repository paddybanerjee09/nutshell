"use client";

import type { FixtureProductHistory } from "@nutshell/server/fixture-history";
import type { VisualHistory } from "@nutshell/core/visual-history";
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";

export const historyTabId = "view:history";

export type ProductHistory = FixtureProductHistory | VisualHistory;
type HistoryResource = { state: "loading" | "unavailable" | "outdated" }
  | { state: "ready"; data: ProductHistory; paging?: "loading" | "unavailable" };
type Scope = { repositoryId: string; revision: string; snapshotKey: string; live: boolean };
type HistoryContextValue = {
  scope: Scope;
  resource: HistoryResource | null;
  load: (mode?: "refresh" | "earlier") => Promise<void>;
};
const HistoryContext = createContext<HistoryContextValue | null>(null);

export function historyEndpoint(repositoryId: string) {
  return `/api/repos/${encodeURIComponent(repositoryId)}/history`;
}

export function useWorkspaceHistory(entityId?: string, enabled = true) {
  const context = useContext(HistoryContext);
  // Each filtered pane owns its cursor. Changing the selection in one split
  // must never replace the history already open in a neighboring pane.
  const scoped = useHistoryResource(entityId && context?.scope.live ? context.scope : undefined, entityId);
  const history = scoped ?? context;
  const load = enabled && history ? history.load : undefined;
  useEffect(() => { void load?.(); }, [load]);
  return enabled ? history : null;
}

export function WorkspaceHistoryProvider({ children, ...scope }: Scope & { children: ReactNode }) {
  const history = useHistoryResource(scope);
  return <HistoryContext.Provider value={history}>{children}</HistoryContext.Provider>;
}

export function appendEarlier(current: VisualHistory, page: VisualHistory): VisualHistory | null {
  if (current.revision !== page.revision || page.repositoryName !== current.repositoryName) return null;
  const seen = new Set(current.entries.map(entry => entry.id));
  const added = page.entries.filter(entry => !seen.has(entry.id) && seen.add(entry.id));
  if (page.truncated && !added.length) return null;
  return { ...page, entries: [...current.entries, ...added] };
}

function useHistoryResource(scope?: Scope, entityId?: string): HistoryContextValue | null {
  const endpoint = scope && historyEndpoint(scope.repositoryId);
  const revision = scope?.revision;
  const live = scope?.live;
  const snapshotKey = JSON.stringify([endpoint, scope?.snapshotKey, entityId]);
  const [result, setResult] = useState<{ revision: string; value: HistoryResource } | null>(null);
  const request = useRef<{ revision: string; controller: AbortController } | null>(null);
  const stored = useRef<{ key: string; data: ProductHistory } | null>(null);

  useEffect(() => () => {
    request.current?.controller.abort();
    request.current = null;
    stored.current = null;
  }, [snapshotKey]);

  const load = useCallback(async (mode?: "refresh" | "earlier") => {
    const current = stored.current?.key === snapshotKey ? stored.current.data : null;
    if (!endpoint || request.current?.revision === snapshotKey || (!mode && current)) return;
    const earlier = mode === "earlier" && current?.truncated && "repositoryName" in current ? current : null;
    const query = new URLSearchParams();
    if (entityId) query.set("entity", entityId);
    const before = earlier?.entries.at(-1)?.id;
    if (before) query.set("before", before);
    request.current?.controller.abort();
    const controller = new AbortController();
    request.current = { controller, revision: snapshotKey };
    const publish = (value: HistoryResource) => setResult({ revision: snapshotKey, value });
    publish(earlier ? { state: "ready", data: earlier, paging: "loading" } : { state: "loading" });
    try {
      const response = await fetch(endpoint + (query.size ? "?" + query : ""), { cache: "no-store", redirect: "error",
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]) });
      if (response.status >= 500) throw new Error("History temporarily unavailable");
      const page = response.ok ? await response.json() as ProductHistory : null;
      if (controller.signal.aborted) return;
      if (!page || live !== ("repositoryName" in page)) {
        stored.current = null;
        publish({ state: "unavailable" });
        return;
      }
      const data = earlier && "repositoryName" in page ? appendEarlier(earlier, page) : page;
      if (!data || (live && data.revision !== revision)) {
        stored.current = null;
        publish({ state: "outdated" });
        return;
      }
      stored.current = { key: snapshotKey, data };
      publish({ state: "ready", data });
    } catch {
      if (!controller.signal.aborted) publish(earlier
        ? { state: "ready", data: earlier, paging: "unavailable" } : { state: "unavailable" });
    } finally {
      if (request.current?.controller === controller) request.current = null;
    }
  }, [endpoint, snapshotKey, revision, live, entityId]);

  return scope ? { scope, resource: result?.revision === snapshotKey ? result.value : null, load } : null;
}

export function WorkspaceEntityHistoryLinks({ entityId, onOpen }: { entityId: string; onOpen: (changeId?: string) => void }) {
  const history = useWorkspaceHistory(entityId);
  const resource = history?.resource;
  const recent = resource?.state === "ready" ? resource.data.entries.filter((entry) => entry.change.entity_ids.includes(entityId)).slice(0, 4) : [];

  return <section className="workspace-entity-history" aria-label="Recent changes">
    <h2>Recent changes</h2>
    {recent.length > 0 && <ul>{recent.map(({ id, change }) => <li key={id}>
      <button type="button" className="workspace-wikilink" onClick={() => onOpen(id)}>{change.summary}</button>
    </li>)}</ul>}
    {resource?.state === "ready" && recent.length === 0 && <p>No changes for this entity in the loaded history.</p>}
    {resource?.state === "outdated" && <p role="status">The index changed. Reload the workspace.</p>}
    <button type="button" className="workspace-wikilink" onClick={() => onOpen()}>View history</button>
  </section>;
}
