"use client";

import type { TeamNoteList } from "@nutshell/server/team-notes";
import type { TeamTaskList } from "@nutshell/server/team-tasks";
import { useRef, useState } from "react";
import { firstWorkPage, matchesProvider, workPageRequest, type WorkFilters, type WorkPage } from "./workspace-work";

export type WorkNavigation = {
  filters: WorkFilters;
  query: string;
  setQuery: (value: string) => void;
  page: number;
  search: (filters: WorkFilters) => void;
  move: (direction: "previous" | "next") => void;
  activate: () => Promise<void>;
  refresh: (reset?: boolean) => Promise<void>;
};

export function useWorkResults<List extends TeamTaskList | TeamNoteList>(
  kind: "tasks" | "notes", repositoryId: string, live: boolean, sessionRef: string | undefined,
  clearEditor: () => void, initialTask?: string | null,
) {
  const endpoint = "/api/repos/" + encodeURIComponent(repositoryId) + "/" + kind;
  const [data, setData] = useState<List | null>(null);
  const [page, setPage] = useState(() => firstWorkPage({}, initialTask ?? undefined));
  const [query, setQuery] = useState("");
  const [selectedId, choose] = useState(initialTask);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [loading, setLoading] = useState(false);
  // One in-flight operation per provider, even if the view is open in multiple panes.
  const operation = useRef<"load" | "mutate" | null>(null);

  function clearAccess() {
    setData(null);
    clearEditor();
    setStatus("");
    setQuery("");
    choose(initialTask);
    setPage(firstWorkPage({}, initialTask ?? undefined));
  }

  async function read(next: WorkPage, mode: "activate" | "navigate" | "refresh" | "saved" | "conflict", target?: string | null) {
    if (operation.current) return;
    operation.current = "load";
    setLoading(true);
    if (mode !== "conflict") setError("");
    if (mode === "navigate" || mode === "refresh") setStatus("");
    try {
      const { url, init } = workPageRequest(endpoint, next, sessionRef);
      const response = await fetch(url, init);
      if (response.status === 403 || response.status === 404) {
        clearAccess();
        setError("Team " + kind + " are unavailable. Reload the workspace.");
        return;
      }
      if (!response.ok) {
        setError(response.status === 400 && next.cursors.length
          ? "The list changed. Refresh " + kind + " to return to the first page."
          : "Couldn’t load team " + kind + ". Try again.");
        return;
      }
      const list = await response.json() as List;
      if (!matchesProvider(list, live, sessionRef) || (data && data.viewerId !== list.viewerId)) {
        clearAccess();
        setError("Team " + kind + " are unavailable. Reload the workspace.");
        return;
      }
      const rows = "tasks" in list ? list.tasks : list.notes;
      const found = rows.some(row => row.id === target);
      // An unavailable link must never select a different task. Explicit navigation leaves the link.
      if (mode === "navigate") choose(rows[0]?.id);
      else if (mode === "activate" || found || next.focusTaskId || target === null) choose(target);
      else choose(undefined);
      if (mode === "saved" && target && !found && Object.values(next.filters).some(Boolean)) {
        setStatus(message => message + ". The saved item is outside these results.");
      }
      setPage(next);
      if (mode === "navigate") setQuery(next.filters.q ?? "");
      setData(list);
    } catch {
      setError("Couldn’t load team " + kind + ". Try again.");
    } finally {
      operation.current = null;
      setLoading(false);
    }
  }

  function first(target?: string | null) {
    return firstWorkPage(page.filters, kind === "tasks" ? target ?? undefined : undefined);
  }

  function afterWrite(id?: string) {
    // Edits move a row in the sort order and can remove it from the active search.
    const next = first(id);
    setData(null);
    choose(id);
    setPage(next);
    void read(next, "saved", id);
  }

  function afterConflict(id: string) {
    // A concurrent edit can change the sort order or remove a match. Keep
    // the editor and its attempted changes mounted while refreshing the list.
    if (page.cursors.length || Object.values(page.filters).some(Boolean) || data?.truncated) {
      void read(first(id), "conflict", id);
    }
  }

  const navigation: WorkNavigation = {
    filters: page.filters, query, setQuery, page: page.cursors.length + 1,
    activate: () => read(page, "activate", selectedId),
    refresh: reset => reset ? read(firstWorkPage({}), "navigate") : read(first(selectedId), "refresh", selectedId),
    search: filters => void read(firstWorkPage(filters), "navigate"),
    move(direction) {
      if (direction === "next" && data?.nextCursor) {
        void read({ ...page, cursors: [...page.cursors, data.nextCursor] }, "navigate");
      } else if (direction === "previous" && page.cursors.length) {
        void read({ ...page, cursors: page.cursors.slice(0, -1) }, "navigate");
      }
    },
  };

  return { endpoint, data, setData, navigation, selectedId, choose, operation, loading, error, setError, status, setStatus, clearAccess, afterWrite, afterConflict };
}
