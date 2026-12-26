"use client";

import type { TeamNote } from "@nutshell/server/team-notes";
import { FileText, Pencil, Plus, RefreshCw, Trash2 } from "lucide-react";
import { useEffect, useEffectEvent, useId, useState } from "react";
import { WorkspaceTeamNoteEditor } from "./workspace-team-note-editor";
import { useWorkspaceTeamNotes } from "./workspace-team-notes";
import { noteControls } from "./workspace-work";
import { useWorkFocus, workListKeys, WorkPrompt, WorkSearch } from "./workspace-work-search";
import "./workspace-team-note-panel.css";

type NotesClient = ReturnType<typeof useWorkspaceTeamNotes>;

function NoteForm({ client }: { client: NotesClient }) {
  const { editor, dirty, pending, loading, change, resolveConflict, save, cancel } = client;
  if (!editor) return null;
  const { note, fields, conflict } = editor;
  if (!client.data || !noteControls(client.data, note).edit) return <div className="workspace-note-message">
    <p role="alert">You can no longer edit this note.</p>
    <button type="button" onClick={cancel}>Close note editor</button>
  </div>;
  const label = note ? "Edit note" : "New note";
  return <form className="workspace-note-editor" aria-label={label} onSubmit={(event) => {
    event.preventDefault();
    void save();
  }}>
    <div className="workspace-note-detail-heading">
      <h2>{label}</h2>
      <span>{dirty ? "Unsaved edits" : note ? `Version ${note.version}` : "Unsaved note"}</span>
    </div>
    {conflict && <section className="workspace-note-conflict" aria-label="Note version conflict">
      <p role="alert">This note changed after you opened it. Your attempted edits are still here.</p>
      <details open>
        <summary>Compare current saved note</summary>
        <h3>{conflict.note.title}</h3>
        <p>Version {conflict.note.version}</p>
        <WorkspaceTeamNoteEditor content={conflict.note.content} label="Current saved note body" />
      </details>
      <div className="workspace-note-actions">
        <button type="button" disabled={loading} onClick={() => resolveConflict(true)}>Keep edits with version {conflict.note.version}</button>
        <button type="button" disabled={loading} onClick={() => resolveConflict(false)}>Discard edits and load saved version</button>
      </div>
    </section>}
    <label>Title<input required value={fields.title} disabled={pending} onChange={(event) => change({ title: event.currentTarget.value })} /></label>
    <WorkspaceTeamNoteEditor content={fields.content} disabled={pending} onChange={(content) => change({ content })} />
    <div className="workspace-note-actions">
      <button type="submit" className="work-primary" disabled={pending || loading || Boolean(conflict) || Boolean(note && !dirty)}>Save note</button>
      <button type="button" disabled={pending} onClick={cancel}>Cancel note edits</button>
    </div>
  </form>;
}

export function WorkspaceTeamNotePanel() {
  const client = useWorkspaceTeamNotes();
  const { area, show } = useWorkFocus();
  const listId = useId();
  const { data, selected, editor, loading, pending, error, status, navigation } = client;
  const [deleting, setDeleting] = useState<TeamNote | null>(null);

  const activate = useEffectEvent(() => void navigation.activate());
  useEffect(() => { activate(); }, []);

  const actions = data && selected && noteControls(data, selected);
  const confirmDelete = deleting === selected ? deleting : null;

  return <section className="workspace-notes-panel" aria-label="Team notes">
    <header className="workspace-notes-header">
      <div><h1>Team notes</h1><p>Shared in this repository workspace</p></div>
      <div className="workspace-note-actions">
        {data && <>
          <button type="button" className="work-refresh" aria-label="Refresh notes" title="Refresh notes"
            disabled={pending || loading || Boolean(editor)} onClick={() => void navigation.refresh()}><RefreshCw aria-hidden="true" /></button>
          {noteControls(data).edit && <button type="button" className="work-primary" disabled={pending || loading}
            onClick={() => show("editor", () => { setDeleting(null); client.edit(); })}><Plus aria-hidden="true" />New note</button>}
        </>}
      </div>
    </header>
    {(pending || status) && <p className="workspace-note-message" role="status">{pending ? "Saving note change…" : status}</p>}
    {error && <p className="workspace-note-message" role="alert">{error}</p>}
    {!data ? (
      loading || !error ? <p className="workspace-note-message" role="status">Loading team notes…</p>
        : <div className="workspace-note-message"><button type="button" onClick={() => void navigation.refresh()}>Retry notes</button></div>
    ) : <>
      <WorkSearch data={data} navigation={navigation} locked={pending || Boolean(editor)} loading={loading} />
      <div className="workspace-notes-main" ref={area}>
        {data.notes.length > 0 && <aside className="workspace-note-list" key={data.notes[0]?.id}>
          <ul role="list" aria-label="Repository notes" onKeyDown={workListKeys}>
            {data.notes.map((note) => <li key={note.id}>
              <button type="button" aria-label={note.title} aria-describedby={listId + note.id} aria-pressed={selected?.id === note.id}
                disabled={pending || loading} onClick={() => show("detail", () => { setDeleting(null); client.select(note.id); })}>
                <FileText aria-hidden="true" /><span dir="auto">{note.title}</span>
                <small id={listId + note.id}>Version {note.version}</small>
              </button>
            </li>)}
          </ul>
        </aside>}
        {editor ? <NoteForm client={client} /> : selected ? <section className="workspace-note-detail" aria-label="Selected note" tabIndex={-1}>
          <div className="workspace-note-detail-heading"><h2 dir="auto">{selected.title}</h2><span>Version {selected.version}</span></div>
          <WorkspaceTeamNoteEditor content={selected.content} label="Saved note body" />
          {(actions?.edit || actions?.remove) && <div className="workspace-note-actions">
            {actions.edit && <button type="button" className="work-primary" disabled={pending || loading}
              onClick={() => show("editor", () => { setDeleting(null); client.edit(selected); })}><Pencil aria-hidden="true" />Edit note</button>}
            {actions.remove && !confirmDelete && <button type="button" className="work-danger" disabled={pending || loading}
              onClick={() => setDeleting(selected)}><Trash2 aria-hidden="true" />Delete note</button>}
          </div>}
          {actions?.remove && confirmDelete && <div className="workspace-note-conflict">
            <p>Delete this repository note?</p>
            <div className="workspace-note-actions">
              <button type="button" className="work-danger" disabled={pending || loading}
                onClick={() => { setDeleting(null); void client.remove(confirmDelete); }}>Confirm delete</button>
              <button type="button" onClick={() => setDeleting(null)}>Cancel deletion</button>
            </div>
          </div>}
        </section> : !loading && <WorkPrompt kind="note" hasRows={data.notes.length > 0} canCreate={noteControls(data).edit}
          filtered={navigation.page > 1 || Object.values(navigation.filters).some(Boolean)} />}
      </div>
    </>}
  </section>;
}
