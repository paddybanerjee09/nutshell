"use client";

import type { CreateTeamTaskInput, TeamTask, TeamTaskConflict, TeamTaskList, TeamTaskStatus } from "@nutshell/server/team-tasks";
import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { matchesProvider, taskControls, taskSelection } from "./workspace-work";

export const taskStatusLabels: Record<TeamTaskStatus, string> = {
  todo: "To do", in_progress: "In progress", blocked: "Blocked", done: "Done",
};

export type TaskFields = {
  title: string;
  description: string;
  assigneeId: string;
  deadline: string;
  status: TeamTaskStatus;
  blocker: string;
  entityIds: string[];
  issueNumbers: string;
  pullRequestNumbers: string;
};

type TaskEditor = { task: TeamTask | null; baseline: TaskFields; fields: TaskFields; conflict: TeamTaskConflict | null };
type DeleteConfirmation = { id: string; version: number };
type ListResult = TeamTaskList & { status: "ready" };
type TaskClient = {
  data: ListResult | null;
  loading: boolean;
  error: string;
  status: string;
  pending: boolean;
  selected: TeamTask | null;
  missing: boolean;
  editor: TaskEditor | null;
  deleteConfirmation: DeleteConfirmation | null;
  load: (reset?: boolean) => Promise<void>;
  select: (id: string) => void;
  edit: (task?: TeamTask) => void;
  change: (patch: Partial<TaskFields>) => void;
  cancel: () => void;
  resolveConflict: (keep: boolean) => void;
  save: () => Promise<void>;
  confirmDelete: (task: TeamTask) => void;
  cancelDelete: () => void;
  remove: () => Promise<void>;
};

const TaskContext = createContext<TaskClient | null>(null);

export function useWorkspaceTasks() {
  const value = useContext(TaskContext);
  if (!value) throw new Error("Team tasks require the workspace task state.");
  return value;
}

export function fieldsFor(viewerId: string, task?: TeamTask): TaskFields {
  return {
    title: task?.title ?? "", description: task?.description ?? "", assigneeId: task ? task.assigneeId ?? "" : viewerId,
    deadline: task?.deadline ?? "", status: task?.status ?? "todo", blocker: task?.blocker ?? "",
    entityIds: task?.entityIds ?? [], issueNumbers: task?.issueNumbers.join(", ") ?? "",
    pullRequestNumbers: task?.pullRequestNumbers.join(", ") ?? "",
  };
}

function changesBetween<T extends object>(baseline: T, next: T): Partial<T> {
  return Object.fromEntries((Object.keys(next) as (keyof T)[])
    .filter((key) => JSON.stringify(baseline[key]) !== JSON.stringify(next[key]))
    .map((key) => [key, next[key]])) as Partial<T>;
}

function references(input: string) {
  const values = input.trim().split(/[\s,]+/u).filter(Boolean);
  if (values.some((value) => !/^#?[1-9]\d*$/u.test(value))) throw new Error("Use positive whole reference numbers.");
  const numbers = values.map((value) => Number(value.replace(/^#/u, "")));
  if (numbers.some((number) => !Number.isSafeInteger(number))) throw new Error("Use positive whole reference numbers.");
  return [...new Set(numbers)];
}

export function requestFields(fields: TaskFields): CreateTeamTaskInput {
  const { title, description, assigneeId, deadline, status, blocker, entityIds, issueNumbers, pullRequestNumbers } = fields;
  return { title, description, assigneeId: assigneeId || null, deadline: deadline || null, status, blocker: status === "blocked" ? blocker : null,
    entityIds, issueNumbers: references(issueNumbers), pullRequestNumbers: references(pullRequestNumbers) };
}

function messageFor(status: number) {
  if (status === 403) return "Your current repository permissions do not allow this action.";
  if (status === 404) return "The task is unavailable.";
  return "Couldn’t complete the task action. Try again.";
}

async function taskError(response: Response) {
  if (response.status === 400) {
    const body = await response.json().catch(() => null) as { message?: string } | null;
    if (body?.message) return body.message;
  }
  return messageFor(response.status);
}

export function WorkspaceTasksProvider({ repositoryId, initialTask, live, children }: {
  repositoryId: string; initialTask?: string | null; live: boolean; children: ReactNode;
}) {
  const endpoint = "/api/repos/" + encodeURIComponent(repositoryId) + "/tasks";
  const [data, setData] = useState<ListResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [selectedId, setSelectedId] = useState(initialTask);
  const target = useRef(initialTask);
  const [editor, setEditor] = useState<TaskEditor | null>(null);
  const [deleteConfirmation, setDeleteConfirmation] = useState<DeleteConfirmation | null>(null);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [pending, setPending] = useState(false);
  const loadingRef = useRef(false);
  const mutation = useRef(false);
  const { selected, missing } = taskSelection(data?.tasks ?? [], selectedId);
  const dirty = Boolean(editor && Object.keys(changesBetween(editor.baseline, editor.fields)).length);

  useEffect(() => {
    if (!dirty && !pending) return;
    function protect(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = "";
    }
    window.addEventListener("beforeunload", protect);
    return () => window.removeEventListener("beforeunload", protect);
  }, [dirty, pending]);

  function choose(id?: string) {
    target.current = id;
    setSelectedId(id);
  }

  const clearAccess = useCallback(() => {
    setData(null);
    setEditor(null);
    setDeleteConfirmation(null);
    setStatus("");
  }, []);

  const load = useCallback(async (reset = false) => {
    if (loadingRef.current || mutation.current) return;
    if (reset) {
      target.current = undefined;
      setSelectedId(undefined);
    }
    loadingRef.current = true;
    setLoading(true);
    setError("");
    try {
      const query = target.current ? "?" + new URLSearchParams({ task: target.current }) : "";
      const response = await fetch(endpoint + query, { cache: "no-store", signal: AbortSignal.timeout(15_000) });
      if (!response.ok) {
        if (response.status === 403 || response.status === 404) clearAccess();
        setError(messageFor(response.status));
        return;
      }
      const list = await response.json() as ListResult;
      if (!matchesProvider(list, live)) {
        clearAccess();
        setError("Team tasks are unavailable.");
        return;
      }
      setData(list);
    } catch {
      setError("Couldn’t load team tasks. Try again.");
    } finally {
      loadingRef.current = false;
      setLoading(false);
    }
  }, [clearAccess, endpoint, live]);

  function replaceTask(task: TeamTask) {
    setData((current) => current && {
      ...current,
      tasks: current.tasks.some(({ id }) => id === task.id)
        ? current.tasks.map((stored) => stored.id === task.id ? task : stored)
        : [task, ...current.tasks],
    });
  }

  function cancel() {
    if (mutation.current) return;
    setEditor(null);
    setDeleteConfirmation(null);
    setError("");
  }

  function select(id: string) {
    if (mutation.current || loadingRef.current || selectedId === id || !data?.tasks.some(task => task.id === id)) return;
    if (dirty) {
      setError("Save or cancel your current task edits first.");
      return;
    }
    cancel();
    setStatus("");
    choose(id);
  }

  function edit(task?: TeamTask) {
    if (!data || mutation.current || loadingRef.current) return;
    const controls = taskControls(data, task);
    if (!controls.details && !controls.status) return;
    if (dirty) {
      setError("Save or cancel your current task edits first.");
      return;
    }
    const fields = fieldsFor(data.viewerId, task);
    setEditor({ task: task ?? null, baseline: fields, fields, conflict: null });
    setDeleteConfirmation(null);
    setStatus("");
    setError("");
    choose(task?.id);
  }

  function change(patch: Partial<TaskFields>) {
    if (mutation.current) return;
    setEditor((current) => current && { ...current, fields: { ...current.fields, ...patch } });
  }

  function resolveConflict(keep: boolean) {
    if (!data || !editor?.conflict || mutation.current) return;
    const task = editor.conflict.task;
    const current = fieldsFor(data.viewerId, task);
    const attempted = keep ? changesBetween(editor.baseline, editor.fields) : {};
    const controls = taskControls(data, task);
    const changedAssignment = attempted.assigneeId !== undefined && attempted.assigneeId !== current.assigneeId;
    if (!controls.status) {
      delete attempted.status;
      delete attempted.blocker;
    }
    if (changedAssignment && (attempted.assigneeId
      ? !controls.assignees.some(member => member.id === attempted.assigneeId) : !controls.unassign)) delete attempted.assigneeId;
    if (!controls.details && !controls.status) {
      setEditor(null);
      setStatus("The current saved task is loaded. You can no longer edit this task.");
      return;
    }
    setEditor({ task, baseline: current, fields: { ...current, ...attempted }, conflict: null });
    setError("");
    setStatus(keep && editor.task?.assigneeId !== task.assigneeId
      ? "The assignment changed. Review your remaining edits before saving."
      : keep ? "Your edits are ready to save against the current version." : "The current saved task is loaded.");
  }

  async function save() {
    if (!data || !editor || editor.conflict || mutation.current || loadingRef.current) return;
    const { task, baseline, fields } = editor;
    const controls = taskControls(data, task, fields.assigneeId);
    if (!controls.details && !controls.status) return;
    let input: CreateTeamTaskInput | { version: number; changes: Partial<CreateTeamTaskInput> };
    try {
      if (task && !controls.details) {
        const changes = changesBetween({ status: baseline.status, blocker: baseline.blocker },
          { status: fields.status, blocker: fields.status === "blocked" ? fields.blocker : "" });
        if (!Object.keys(changes).length) return;
        input = { version: task.version, changes: { status: fields.status, blocker: fields.status === "blocked" ? fields.blocker : null } };
      } else {
        const values = requestFields(fields);
        if (task) {
          const changes = changesBetween(requestFields(baseline), values);
          if (!Object.keys(changes).length) return;
          input = { version: task.version, changes };
        } else input = values;
      }
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Check the task fields.");
      return;
    }
    mutation.current = true;
    setPending(true);
    setError("");
    setStatus("");
    try {
      const response = await fetch(task ? endpoint + "/" + encodeURIComponent(task.id) : endpoint, {
        method: task ? "PATCH" : "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input), signal: AbortSignal.timeout(15_000),
      });
      if (response.status === 409) {
        const conflict = await response.json() as TeamTaskConflict;
        replaceTask(conflict.task);
        setEditor((current) => current && { ...current, conflict });
      } else if (response.ok) {
        const { task: saved } = await response.json() as { task: TeamTask };
        replaceTask(saved);
        choose(saved.id);
        setEditor(null);
        setStatus(task ? "Task saved" : "Task created");
      } else {
        if (live && (response.status === 403 || response.status === 404)) clearAccess();
        setError(await taskError(response));
      }
    } catch {
      setError("Couldn’t save the task. Your edits are still open.");
    } finally {
      mutation.current = false;
      setPending(false);
    }
  }

  function confirmDelete(task: TeamTask) {
    if (mutation.current || !data || !taskControls(data, task).remove) return;
    setDeleteConfirmation({ id: task.id, version: task.version });
    setStatus("");
    setError("");
  }

  async function remove() {
    if (!data || !selected || !taskControls(data, selected).remove || deleteConfirmation?.id !== selected.id ||
      mutation.current || loadingRef.current) return;
    const { id, version } = deleteConfirmation;
    mutation.current = true;
    setPending(true);
    setError("");
    try {
      const response = await fetch(endpoint + "/" + encodeURIComponent(id), {
        method: "DELETE", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ version }), signal: AbortSignal.timeout(15_000),
      });
      if (response.status === 409) {
        const { task } = await response.json() as TeamTaskConflict;
        replaceTask(task);
        setDeleteConfirmation(null);
        setError("The task changed. Review the saved version before confirming deletion again.");
      } else if (response.ok) {
        setData((current) => current && { ...current, tasks: current.tasks.filter((task) => task.id !== id) });
        choose();
        setDeleteConfirmation(null);
        setStatus("Task deleted");
      } else {
        if (live && (response.status === 403 || response.status === 404)) clearAccess();
        setError(await taskError(response));
      }
    } catch {
      setError("Couldn’t delete the task. Try again.");
    } finally {
      mutation.current = false;
      setPending(false);
    }
  }

  return <TaskContext.Provider value={{
    data, loading, error, status, pending, selected, missing, editor, deleteConfirmation, load, select, edit, change, cancel,
    resolveConflict, save, confirmDelete, cancelDelete: () => setDeleteConfirmation(null), remove,
  }}>{children}</TaskContext.Provider>;
}
