"use client";

import type { TeamTask, TeamTaskStatus } from "@nutshell/server/team-tasks";
import { CalendarDays, Circle, CircleCheck, CircleDashed, CirclePause, Copy, Link2, Pencil, Plus, RefreshCw, Trash2 } from "lucide-react";
import { useEffect, useEffectEvent, useId, useState } from "react";
import type { WorkspaceData } from "./workspace-data";
import { taskStatusLabels, useWorkspaceTasks } from "./workspace-tasks";
import { taskControls, taskHref } from "./workspace-work";
import { useWorkFocus, workListKeys, WorkPrompt, WorkSearch } from "./workspace-work-search";
import "./workspace-task-panel.css";

type TasksState = ReturnType<typeof useWorkspaceTasks>;
type ListData = NonNullable<TasksState["data"]>;
const statusIcons = { todo: Circle, in_progress: CircleDashed, blocked: CirclePause, done: CircleCheck };

function TaskStatus({ value }: { value: TeamTaskStatus }) {
  const Icon = statusIcons[value];
  return <span className="workspace-task-status" data-status={value}><Icon aria-hidden="true" />{taskStatusLabels[value]}</span>;
}

function memberName(data: ListData, id: string | null) {
  if (!id) return "Unassigned";
  return data.members.find((member) => member.id === id)?.name ?? "Unavailable member";
}

function TaskDetails({ task, data, onOpen }: { task: TeamTask; data: ListData; onOpen?: (id: string) => void }) {
  return <>
    {task.description && <p className="workspace-task-description">{task.description}</p>}
    <dl className="workspace-task-properties">
      <dt>Status</dt><dd><TaskStatus value={task.status} /></dd>
      <dt>Assignee</dt><dd>{memberName(data, task.assigneeId)}</dd>
      <dt>Creator</dt><dd>{memberName(data, task.creatorId)}</dd>
      <dt>Deadline</dt><dd>{task.deadline ? <time dateTime={task.deadline}>{task.deadline}</time> : "No deadline"}</dd>
      {task.blocker && <><dt>Blocker reason</dt><dd className="workspace-task-description">{task.blocker}</dd></>}
      <dt>Version</dt><dd>{task.version}</dd>
      {task.entityIds.length > 0 && <>
        <dt>Linked entities</dt>
        <dd><ul>{task.entityIds.map((id) => {
          const entity = data.entities.find((item) => item.id === id);
          return <li key={id}>{entity && onOpen
            ? <button type="button" className="workspace-wikilink" onClick={() => onOpen("entity:" + id)}>{entity.title}</button>
            : entity?.title ?? "Unavailable entity"}</li>;
        })}</ul></dd>
      </>}
      {task.issueNumbers.length > 0 && <><dt>Issues</dt><dd>{task.issueNumbers.map((number) => "#" + number).join(", ")}</dd></>}
      {task.pullRequestNumbers.length > 0 && <><dt>Pull requests</dt><dd>{task.pullRequestNumbers.map((number) => "#" + number).join(", ")}</dd></>}
    </dl>
  </>;
}

function TaskEditorForm({ client, data }: { client: TasksState; data: ListData }) {
  const labelId = useId();
  const { editor, pending, loading, change, save, cancel, resolveConflict } = client;
  if (!editor) return null;
  const { fields, task, conflict } = editor;
  const { details: editFields, assignees, status: canSetStatus, unassign } = taskControls(data, task, fields.assigneeId);
  if (!editFields && !canSetStatus) return <div className="workspace-task-message">
    <p role="alert">You can no longer edit this task.</p>
    <button type="button" onClick={cancel}>Close task editor</button>
  </div>;
  return <form className="workspace-task-editor" aria-label={task ? "Edit task" : "New task"} onSubmit={(event) => {
    event.preventDefault();
    void save();
  }}>
    <h2>{task ? "Edit task" : "New task"}</h2>
    {task && !editFields && <>
      <h3>{task.title}</h3>
      <TaskDetails task={task} data={data} />
    </>}
    {conflict && <div className="workspace-task-conflict">
      <p role="alert">This task changed after you opened it. Your attempted edits are still here.</p>
      <details open>
        <summary>Compare current saved task</summary>
        <h3>{conflict.task.title}</h3>
        <TaskDetails task={conflict.task} data={data} />
      </details>
      <div className="workspace-task-actions">
        <button type="button" disabled={loading} onClick={() => resolveConflict(true)}>Keep edits with version {conflict.task.version}</button>
        <button type="button" disabled={loading} onClick={() => resolveConflict(false)}>Discard edits and load saved version</button>
      </div>
    </div>}
    <fieldset disabled={pending}>
      {editFields && <>
        <label>Title<input type="text" required value={fields.title} onChange={(event) => change({ title: event.currentTarget.value })} /></label>
        <label><span id={labelId + "-description"}>Description</span>
          <textarea aria-labelledby={labelId + "-description"} rows={4} value={fields.description}
            onChange={(event) => change({ description: event.currentTarget.value })} />
        </label>
        <div className="workspace-task-field-row">
          <label><span id={labelId + "-assignee"}>Assignee</span>
            <select aria-labelledby={labelId + "-assignee"} required={!data.workspaceRole} value={fields.assigneeId}
              disabled={!unassign && !assignees.length}
              onChange={(event) => {
                const assigneeId = event.currentTarget.value;
                const resetStatus = !task && !taskControls(data, task, assigneeId).status;
                change({ assigneeId, ...(resetStatus ? { status: "todo", blocker: "" } : {}) });
              }}>
              {(unassign || task?.assigneeId === null) && <option value="">Unassigned</option>}
              {fields.assigneeId && !assignees.some(({ id }) => id === fields.assigneeId) &&
                <option value={fields.assigneeId} disabled>{memberName(data, fields.assigneeId)}</option>}
              {assignees.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
            </select>
          </label>
          <label>Deadline<input type="date" value={fields.deadline} onChange={(event) => change({ deadline: event.currentTarget.value })} /></label>
        </div>
      </>}
      <label><span id={labelId + "-status"}>Status</span>
        <select aria-labelledby={labelId + "-status"} disabled={!canSetStatus} value={fields.status} onChange={(event) => {
          const status = event.currentTarget.value as TeamTaskStatus;
          change({ status, blocker: status === "blocked" ? fields.blocker : "" });
        }}>
          {Object.entries(taskStatusLabels).map(([status, label]) => <option key={status} value={status}>{label}</option>)}
        </select>
      </label>
      {!canSetStatus && (!task || task.assigneeId === null) && <p>Assign this task to yourself and save before updating its status.</p>}
      {fields.status === "blocked" && <label><span id={labelId + "-blocker"}>Blocker reason</span>
        <textarea aria-labelledby={labelId + "-blocker"} disabled={!canSetStatus} required rows={2} value={fields.blocker}
          onChange={(event) => change({ blocker: event.currentTarget.value })} />
      </label>}
      {editFields && <>
        {data.entities.length > 0 && <fieldset className="workspace-task-entities">
          <legend>Linked entities</legend>
          {data.entities.map((entity) => (
            <label key={entity.id}>
              <input type="checkbox" checked={fields.entityIds.includes(entity.id)} onChange={(event) => change({
                entityIds: event.currentTarget.checked ? [...fields.entityIds, entity.id] : fields.entityIds.filter((id) => id !== entity.id),
              })} />
              <span>{entity.title}</span>
            </label>
          ))}
        </fieldset>}
        <div className="workspace-task-field-row">
          <label>Issue numbers<input type="text" inputMode="numeric" placeholder="1, 2" value={fields.issueNumbers}
            onChange={(event) => change({ issueNumbers: event.currentTarget.value })} /></label>
          <label>Pull request numbers<input type="text" inputMode="numeric" placeholder="3, 4" value={fields.pullRequestNumbers}
            onChange={(event) => change({ pullRequestNumbers: event.currentTarget.value })} /></label>
        </div>
      </>}
    </fieldset>
    <div className="workspace-task-actions">
      <button className="work-primary" type="submit" disabled={pending || loading || Boolean(conflict)}>Save task</button>
      <button type="button" disabled={pending} onClick={cancel}>Cancel task edits</button>
    </div>
  </form>;
}

export function WorkspaceTaskPanel({ data: repository, onOpen }: { data: WorkspaceData; onOpen: (id: string) => void }) {
  const briefLabelId = useId();
  const listId = useId();
  const client = useWorkspaceTasks();
  const { area, show } = useWorkFocus();
  const { data, editor, selected, loading, navigation, pending, status, error, deleteConfirmation } = client;
  const [brief, setBrief] = useState<{ id: string; version: number; text: string } | null>(null);
  const [clipboard, setClipboard] = useState("");

  const activate = useEffectEvent(() => void navigation.activate());
  useEffect(() => { activate(); }, []);

  const actions = data && taskControls(data, selected);
  const canEdit = actions?.details || actions?.status;
  const canDelete = actions?.remove;
  const activeBrief = brief && selected?.id === brief.id && selected.version === brief.version ? brief.text : null;

  async function copyBrief(task: TeamTask, list: ListData) {
    const href = new URL(taskHref(repository.repositoryHref, task.id), window.location.origin).href;
    const revision = list.sourceRevision ?? repository.revision;
    const entities = task.entityIds.map((id) => list.entities.find((entity) => entity.id === id)?.title ?? id);
    const text = [
      "# " + task.title, "", "Workspace " + href, "Indexed source revision " + revision,
      "Task " + task.id, "Task version " + task.version, "Status " + taskStatusLabels[task.status],
      "Assignee " + memberName(list, task.assigneeId),
      ...(task.deadline ? ["Deadline " + task.deadline] : []),
      ...(task.blocker ? ["Blocker " + task.blocker] : []),
      ...(entities.length ? ["Linked entities " + entities.join(", ")] : []),
      ...(task.issueNumbers.length ? ["Issues " + task.issueNumbers.map((number) => "#" + number).join(", ")] : []),
      ...(task.pullRequestNumbers.length ? ["Pull requests " + task.pullRequestNumbers.map((number) => "#" + number).join(", ")] : []),
      ...(task.description ? ["", task.description] : []),
    ].join("\n");
    setBrief({ id: task.id, version: task.version, text });
    try {
      await navigator.clipboard.writeText(text);
      setClipboard("Task brief copied");
    } catch {
      setClipboard("Select and copy the task brief.");
    }
  }

  return <section className="workspace-tasks-panel" aria-label="Team tasks">
    <header className="workspace-tasks-header">
      <h1>Team tasks</h1>
      {data && <div className="workspace-task-actions">
        <button type="button" className="work-refresh" aria-label="Refresh tasks" title="Refresh tasks"
          disabled={pending || loading || Boolean(editor)} onClick={() => void navigation.refresh()}><RefreshCw aria-hidden="true" /></button>
        {taskControls(data).details && <button type="button" className="work-primary" disabled={pending || loading}
          onClick={() => show("editor", () => client.edit())}><Plus aria-hidden="true" />New task</button>}
      </div>}
    </header>
    {(pending || status) && <p className="workspace-task-message" role="status">{pending ? "Updating task…" : status}</p>}
    {error && <p className="workspace-task-message" role="alert">{error}</p>}
    {!data ? (
      loading || !error ? <p className="workspace-task-message" role="status">Loading team tasks…</p>
        : <div className="workspace-task-message workspace-task-actions">
          <button type="button" onClick={() => void navigation.refresh()}>Retry tasks</button>
          {client.missing && <button type="button" onClick={() => void navigation.refresh(true)}>View team tasks</button>}
        </div>
    ) : <>
      {client.missing && !editor && <p className="workspace-task-message" role="alert">The selected task is unavailable.</p>}
      <WorkSearch data={data} navigation={navigation} locked={pending || Boolean(editor)} loading={loading} />
      <div className="workspace-tasks-body" ref={area}>
        {data.tasks.length > 0 && <div className="workspace-task-list" key={data.tasks[0]?.id}>
          <ul role="list" aria-label="Repository tasks" onKeyDown={workListKeys}>
            {data.tasks.map((task) => (
              <li key={task.id}>
                <button type="button" aria-label={task.title} aria-describedby={listId + task.id} aria-pressed={selected?.id === task.id} disabled={pending || loading}
                  onClick={() => show("detail", () => client.select(task.id))}>
                  <span dir="auto">{task.title}</span>
                  <small id={listId + task.id}><TaskStatus value={task.status} /><bdi>{memberName(data, task.assigneeId)}</bdi>
                    {task.deadline && <time dateTime={task.deadline}><CalendarDays aria-hidden="true" />{task.deadline}</time>}
                  </small>
                </button>
              </li>
            ))}
          </ul>
        </div>}
        {editor ? <TaskEditorForm client={client} data={data} /> : selected ? (
          <section className="workspace-task-detail" aria-label="Selected task" tabIndex={-1}>
            <h2 dir="auto">{selected.title}</h2>
            <TaskDetails task={selected} data={data} onOpen={onOpen} />
            <div className="workspace-task-actions">
              {canEdit && <button type="button" className="work-primary" disabled={pending || loading}
                onClick={() => show("editor", () => client.edit(selected))}><Pencil aria-hidden="true" />Edit task</button>}
              <button type="button" disabled={loading} onClick={() => void copyBrief(selected, data)}><Copy aria-hidden="true" />Copy task brief</button>
              <a href={taskHref(repository.repositoryHref, selected.id)}><Link2 aria-hidden="true" />Task link</a>
              {canDelete && !deleteConfirmation &&
                <button type="button" className="work-danger" disabled={pending || loading}
                  onClick={() => client.confirmDelete(selected)}><Trash2 aria-hidden="true" />Delete task</button>}
            </div>
            {canDelete && deleteConfirmation?.id === selected.id && <div className="workspace-task-conflict">
              <p>Delete this repository task?</p>
              <div className="workspace-task-actions">
                <button type="button" className="work-danger" disabled={pending || loading} onClick={() => void client.remove()}>Confirm delete</button>
                <button type="button" disabled={pending} onClick={client.cancelDelete}>Cancel deletion</button>
              </div>
            </div>}
            {activeBrief && <>
              <p role="status">{clipboard}</p>
              <label className="workspace-task-brief"><span id={briefLabelId}>Task brief</span>
                <textarea aria-labelledby={briefLabelId} readOnly rows={8} value={activeBrief} />
              </label>
            </>}
          </section>
        ) : !loading && <WorkPrompt kind="task" hasRows={data.tasks.length > 0} canCreate={taskControls(data).details}
          filtered={navigation.page > 1 || Object.values(navigation.filters).some(Boolean)} />}
      </div>
    </>}
  </section>;
}
