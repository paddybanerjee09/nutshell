"use client";

import { teamSearchLimit } from "@nutshell/core/team-search";
import type { TeamTaskList, TeamTaskStatus } from "@nutshell/server/team-tasks";
import type { TeamNoteList } from "@nutshell/server/team-notes";
import { ChevronLeft, ChevronRight, FileText, ListChecks, Search, X } from "lucide-react";
import { useRef, type KeyboardEvent } from "react";
import { taskStatusLabels } from "./workspace-tasks";
import type { WorkFilters } from "./workspace-work";
import type { WorkNavigation } from "./workspace-work-results";
import "./workspace-work-search.css";

// Move only the pane that initiated the action. Several panes can share selection.
export function useWorkFocus() {
  const area = useRef<HTMLDivElement>(null);
  function show(view: "detail" | "editor", action: () => void) {
    const panel = area.current;
    const origin = document.activeElement;
    action();
    requestAnimationFrame(() => {
      if (!panel?.isConnected || (document.activeElement !== origin && document.activeElement !== document.body)) return;
      const target = view === "editor" ? ":scope > form :is(input, select):enabled" : ":scope > section[tabindex]";
      panel.querySelector<HTMLElement>(target)?.focus();
    });
  }
  return { area, show };
}

export function workListKeys(event: KeyboardEvent<HTMLUListElement>) {
  if (event.altKey || event.ctrlKey || event.metaKey || !["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
  const rows = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button:enabled"));
  const index = rows.findIndex(row => row === event.target);
  if (index === -1) return;
  event.preventDefault();
  const next = event.key === "Home" ? 0 : event.key === "End" ? rows.length - 1 : index + (event.key === "ArrowDown" ? 1 : -1);
  rows[next]?.focus();
}

export function WorkPrompt({ kind, hasRows, filtered, canCreate }: {
  kind: "task" | "note"; hasRows: boolean; filtered: boolean; canCreate: boolean;
}) {
  const Icon = kind === "task" ? ListChecks : FileText;
  if (!hasRows && filtered) return null;
  const detail = kind === "task" ? "See the assignee, deadline and related work." : "Read the saved version here.";
  const start = kind === "task" ? "Create a task to track an assignment, a deadline or a blocker."
    : "Create a note to share a decision or a checklist with this repository’s members.";
  return <div className="workspace-work-prompt">
    <Icon aria-hidden="true" />
    <strong>{hasRows ? "Select a " + kind : kind === "task" ? "Team assignments" : "Shared notes"}</strong>
    <p>{hasRows ? detail : canCreate ? start : "Your team’s " + kind + "s will appear here."}</p>
  </div>;
}

export function WorkSearch({ data, navigation, loading, locked }: {
  data: TeamTaskList | TeamNoteList; navigation: WorkNavigation; loading: boolean; locked: boolean;
}) {
  const { filters, query, setQuery, page, search, move } = navigation;
  const field = useRef<HTMLInputElement>(null);
  const tasks = "tasks" in data;
  const kind = tasks ? "tasks" : "notes";
  const rows = tasks ? data.tasks : data.notes;
  const paginated = page > 1 || Boolean(data.nextCursor);
  const filtered = Object.values(filters).some(Boolean);
  const changed = query.trim() !== (filters.q ?? "");
  const disabled = locked || loading;
  const label = tasks ? "Clear task filters" : "Clear note search";

  function apply(patch: WorkFilters = {}) {
    if (!disabled) search({ ...filters, ...patch, q: query });
  }

  const empty = page > 1 ? "This page is empty. Go back or refresh the list."
    : filtered ? tasks ? "No tasks match these filters." : "No notes match this search."
    : "No repository " + kind + ".";

  return <div className="workspace-work-search">
    <form role="search" aria-label={tasks ? "Task filters" : "Note search"} onSubmit={event => {
      event.preventDefault();
      apply();
    }}>
      <div className="workspace-work-query">
        <Search aria-hidden="true" />
        <input ref={field} type="search" aria-label={"Search " + kind} placeholder={tasks ? "Title, description or blocker" : "Note title or text"}
          maxLength={teamSearchLimit} disabled={locked} readOnly={loading} autoComplete="off"
          value={query} onChange={event => setQuery(event.currentTarget.value)} />
        <button type="submit" disabled={disabled}>Search</button>
      </div>
      {tasks && <div className="workspace-work-filters">
        <select aria-label="Task status" value={filters.status ?? ""} disabled={disabled}
          onChange={event => apply({ status: event.currentTarget.value as TeamTaskStatus || undefined })}>
          <option value="">All statuses</option>
          {Object.entries(taskStatusLabels).map(([status, label]) => <option key={status} value={status}>{label}</option>)}
        </select>
        <select aria-label="Task assignee" value={filters.assignee ?? ""} disabled={disabled}
          onChange={event => apply({ assignee: event.currentTarget.value || undefined })}>
          <option value="">All assignees</option>
          {data.workspaceRole && <option value="unassigned">Unassigned</option>}
          {filters.assignee && filters.assignee !== "unassigned" && !data.members.some(member => member.id === filters.assignee)
            && <option value={filters.assignee}>Unavailable member</option>}
          {data.members.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
        </select>
        <select aria-label="Task deadline" value={filters.deadline ?? ""} disabled={disabled}
          onChange={event => apply({ deadline: event.currentTarget.value as WorkFilters["deadline"] || undefined })}>
          <option value="">All deadlines</option>
          <option value="overdue">Overdue</option>
          <option value="today">Due today</option>
          <option value="upcoming">Upcoming</option>
          <option value="none">No deadline</option>
        </select>
      </div>}
      {(filtered || query) && <button type="button" aria-label={label} disabled={disabled}
        onClick={() => { field.current?.focus(); search({}); }}><X aria-hidden="true" />Clear</button>}
    </form>
    <div className="workspace-work-results">
      <span role="status">{loading ? "Loading " + kind + "…" : !rows.length ? empty : <>
        {rows.length} {rows.length === 1 ? tasks ? "task" : "note" : kind}
        {paginated ? " on page " + page : ""}{filters.q ? " for “" + filters.q + "”" : ""}
      </>}</span>
      {filters.deadline && filters.deadline !== "none" && <span>Dates in {Intl.DateTimeFormat().resolvedOptions().timeZone}</span>}
      {changed && !disabled && <span>Press Enter to search</span>}
      {!loading && !rows.length && filtered && !locked && !changed && <span>Try a shorter search or clear the filters.</span>}
      {paginated && <div role="group" aria-label={tasks ? "Task pages" : "Note pages"}>
        <button type="button" aria-label={"Previous " + kind} title="Previous page" disabled={disabled || changed || page === 1}
          onClick={() => move("previous")}><ChevronLeft size={16} strokeWidth={1.5} aria-hidden="true" /></button>
        <button type="button" aria-label={"Next " + kind} title="Next page" disabled={disabled || changed || !data.nextCursor}
          onClick={() => move("next")}><ChevronRight size={16} strokeWidth={1.5} aria-hidden="true" /></button>
      </div>}
    </div>
  </div>;
}
