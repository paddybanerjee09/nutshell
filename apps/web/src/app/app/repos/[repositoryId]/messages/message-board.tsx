"use client";

import type { BoardCommand, BoardView, ChatRoom } from "@nutshell/core/messaging";
import { canInWorkspace } from "@nutshell/core/workspace-access";
import {
  ArrowLeft, CheckCheck, Hash, LockKeyhole, Menu, MessageCircle, Pencil, Plus, RefreshCw, SendHorizontal, Trash2, Users, X,
} from "lucide-react";
import { useEffect, useLayoutEffect, useRef } from "react";
import { useHydrated } from "../../../../use-hydrated";
import { PersonalDownload } from "../../../personal-download";
import { canDelete, canSend, earlierCursors } from "./message-api";
import { MessageDialog, type DialogState, personName } from "./message-dialog";
import { useConversation } from "./use-conversation";

const icon = { "aria-hidden": true, size: 16, strokeWidth: 1.5 } as const;
const icons = { board: Hash, direct: MessageCircle, group: Users };
const visibility = { board: "Shared with the workspace", direct: "Private conversation", group: "Invitation-only group" };
const empty = {
  board: "Post a question or share an update with everyone in the workspace.",
  direct: "Only you and your teammate can read messages in this conversation.",
  group: "You can read messages sent after you joined.",
};
const stamp = new Intl.DateTimeFormat("en-GB", {
  timeZone: "UTC", weekday: "short", day: "numeric", month: "short", year: "numeric",
});

function MessageLog({ board, disabled, open }: {
  board: BoardView; disabled: boolean; open: (state: DialogState) => void;
}) {
  const log = useRef<HTMLOListElement>(null);
  const firstUnread = board.messages.find(message => message.sequence > board.readThrough && !message.own && message.body !== null);
  const follow = useRef(true);
  const last = board.messages.at(-1);
  useLayoutEffect(() => {
    const list = log.current;
    if (!list) return;
    const divider = list.querySelector<HTMLElement>(".messages-divider");
    list.scrollTop = divider ? divider.offsetTop : list.scrollHeight;
    follow.current = list.scrollHeight - list.scrollTop - list.clientHeight < 60;
  }, []);
  useLayoutEffect(() => {
    if (log.current && follow.current) log.current.scrollTop = log.current.scrollHeight;
  }, [last?.sequence]);
  return <ol className="messages-log" aria-label="Messages" aria-live="polite" ref={log}
    tabIndex={0} onScroll={event => {
      const list = event.currentTarget;
      follow.current = list.scrollHeight - list.scrollTop - list.clientHeight < 60;
    }}>
    {!board.messages.length && <li className="messages-empty">
      <MessageCircle {...icon} size={18} />
      <strong>No messages yet</strong>
      <p>{canSend(board) ? empty[board.room.kind] : "Updates from your teammates will appear here."}</p>
    </li>}
    {board.messages.map((message, index) => <li key={message.sequence} className="messages-item" data-own={message.own}>
      {board.messages[index - 1]?.createdAt.slice(0, 10) !== message.createdAt.slice(0, 10) &&
        <div className="messages-date">{stamp.format(new Date(message.createdAt))} · UTC</div>}
      {firstUnread === message && board.room.unread > 0 && <div className="messages-divider">Unread messages</div>}
      <time dateTime={message.createdAt} title={new Date(message.createdAt).toUTCString()}>
        {new Date(message.createdAt).toISOString().slice(11, 16)}
      </time>
      <div className="messages-meta">
        <strong>{message.own ? "You" : "GitHub user " + message.githubId}</strong>
        {message.editedAt && message.body !== null && <span>Edited</span>}
        {canDelete(board, message) && <div className="messages-actions">
          {message.own && canSend(board) && <button disabled={disabled} className="quiet-button"
            aria-label="Edit message" title="Edit message" onClick={() => open({ kind: "edit", message })}><Pencil {...icon} /></button>}
          <button disabled={disabled} className="quiet-button" aria-label="Delete message" title="Delete message"
            onClick={() => open({ kind: "delete", message })}><Trash2 {...icon} /></button>
        </div>}
      </div>
      {message.body === null ? <p className="messages-muted">Message deleted</p> : <p dir="auto">{message.body}</p>}
    </li>)}
  </ol>;
}

export function MessageBoard({ repositoryId, initial }: { repositoryId: string; initial: BoardView }) {
  const { board, page, busy, denied, update, sidebar, setSidebar, dialog, changeDialog,
    creation, discardCreation, draft, setDraft, pending, discard, send, sending, error } = useConversation(repositoryId, initial);
  const disabled = !useHydrated() || busy;
  const title = useRef<HTMLHeadingElement>(null);
  const menu = useRef<HTMLButtonElement>(null);
  const mounted = useRef(false);
  useEffect(() => {
    if (mounted.current) (sidebar ? menu : title).current?.focus();
    mounted.current = true;
  }, [sidebar, page.roomId]);
  const home = "/app/repos/" + encodeURIComponent(repositoryId);
  if (!board) return <div className="content-shell">
    <a className="back-link" href="/app">Repositories</a>
    <h1>Messages</h1>
    {denied ? <>
      <p role="alert">This conversation is unavailable. Check your sign-in and workspace access.</p>
      <a href={home + "/messages"}>Return to repository board</a>
    </> : <>
      <p role="alert">Messages are temporarily unavailable.</p>
      <button className="setup-button" disabled={disabled} onClick={() => void update()}>Retry</button>
    </>}
  </div>;
  const { room, rooms, invitations, role, before } = board;
  const Audience = room.kind === "board" ? Users : LockKeyhole;
  const last = board.messages.at(-1);
  const run = (command: BoardCommand) => void update({ command });
  const paginate = (cursors: number[]) => void update({ page: { roomId: room.id, cursors } });
  const alert = error && !dialog && <p role="alert">{error}</p>;
  const roomButton = (item: ChatRoom) => {
    const Icon = icons[item.kind];
    const current = room.id === item.id;
    return <button key={item.id} className="quiet-button messages-room" disabled={disabled}
      aria-label={item.name} aria-current={current ? "page" : undefined} aria-describedby={"unread-" + item.id}
      onClick={() => {
        if (current) setSidebar(false);
        else void update({ page: { roomId: item.id, cursors: [] } });
      }}>
      <Icon {...icon} /><span dir="auto">{item.name}</span>
      <span id={"unread-" + item.id}>{item.unread > 0 && item.unread + " unread"}</span>
    </button>;
  };
  return <div className="messages-shell" data-sidebar={sidebar}>
    <nav className="messages-nav" id="conversations" aria-label="Conversations"
      onKeyDown={event => { if (event.key === "Escape" && sidebar) setSidebar(false); }}>
      <div className="messages-line">
        <a href={home}><ArrowLeft {...icon} />{board.repositoryName}</a>
        <button className="quiet-button messages-toggle" onClick={() => setSidebar(false)}
          ref={menu} aria-label="Close conversations"><X {...icon} /></button>
      </div>
      <h1>Messages</h1>
      {rooms.filter(item => item.kind === "board").map(roomButton)}
      {canInWorkspace(role, "contact") && <>
        <h2>Direct messages</h2>
        {rooms.filter(item => item.kind === "direct").map(roomButton)}
        <button className="quiet-button" disabled={disabled} onClick={() => changeDialog({ kind: "direct" })}>
          <Plus {...icon} />New direct message
        </button>
      </>}
      {canInWorkspace(role, "create-group") && <>
        <h2>Groups</h2>
        {rooms.filter(item => item.kind === "group").map(roomButton)}
        <button className="quiet-button" disabled={disabled} onClick={() => changeDialog({ kind: "create" })}>
          <Plus {...icon} />New group
        </button>
        {invitations.length > 0 && <h2>Invitations</h2>}
        {invitations.map(({ roomId, name }) => <div className="messages-invitation" key={roomId}>
          <strong dir="auto">{name}</strong>
          <div className="messages-actions">
            <button disabled={disabled} className="quiet-button" aria-label={"Accept invitation to " + name}
              onClick={() => run({ action: "accept", roomId })}>Accept</button>
            <button disabled={disabled} className="quiet-button" aria-label={"Decline invitation to " + name}
              onClick={() => run({ action: "decline", roomId })}>Decline</button>
          </div>
        </div>)}
      </>}
      {sidebar && alert}
      <small><bdi>{personName(board.viewer)}</bdi><span>{role}</span></small>
    </nav>
    <section className="messages-conversation" aria-labelledby="room-title">
      <header>
        <button className="quiet-button messages-toggle" aria-controls="conversations" aria-expanded={sidebar}
          onClick={() => setSidebar(true)}><Menu {...icon} />Conversations</button>
        <div className="messages-title">
          <h2 id="room-title" tabIndex={-1} ref={title} dir="auto">{room.name}</h2>
          <span><Audience {...icon} />{visibility[room.kind]}</span>
        </div>
        <div className="messages-actions">
          <span role="status">{room.unread} unread</span>
          {room.unread > 0 && last && last.sequence > board.readThrough && <button className="quiet-button" disabled={disabled}
            onClick={() => run({ action: "read", roomId: room.id, sequence: last.sequence })}>
            <CheckCheck {...icon} />Mark as read
          </button>}
          {room.kind === "group" && <button className="quiet-button" disabled={disabled}
            onClick={() => changeDialog({ kind: "members" })}><Users {...icon} />Group members</button>}
          <PersonalDownload sessionRef={board.sessionRef} disabled={disabled}
            source={{ kind: "messages", repositoryId, roomId: room.id, conversation: room.kind, participationId: board.participationId }} />
          <button className="quiet-button" aria-label="Refresh messages" title="Refresh messages" disabled={disabled}
            onClick={() => void update()}><RefreshCw {...icon} /></button>
        </div>
      </header>
      {(before !== null || page.cursors.length > 0) && <div className="messages-actions messages-paging">
        {before !== null && <button className="quiet-button" disabled={disabled}
          onClick={() => paginate(earlierCursors(board, page.cursors))}>Load earlier messages</button>}
        {page.cursors.length > 1 && <button className="quiet-button" disabled={disabled}
          onClick={() => paginate(page.cursors.slice(0, -1))}>Newer messages</button>}
        {page.cursors.length > 0 && <button className="quiet-button" disabled={disabled}
          onClick={() => paginate([])}>Jump to latest</button>}
      </div>}
      <MessageLog key={[room.id, board.participationId, page.cursors.at(-1)].join("/")}
        board={board} disabled={disabled} open={changeDialog} />
      <footer>
        {!sidebar && alert}
        {canSend(board) ? <form onSubmit={event => { event.preventDefault(); send(); }}>
          <textarea aria-label="Message" aria-describedby="send-hint" rows={2} maxLength={4000} required placeholder="Write a message…"
            value={draft} readOnly={!!pending || disabled} onChange={event => setDraft(event.currentTarget.value)}
            onKeyDown={event => {
              if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                if (!disabled) send();
              }
            }} />
          <div className="messages-line">
            <small id="send-hint">Enter to send · Shift + Enter for a new line</small>
            <div className="messages-actions">
              {draft.length >= 3600 && <small>{4000 - draft.length} characters left</small>}
              {draft && <button className="quiet-button" disabled={disabled} type="button" onClick={discard}>Discard draft</button>}
              <button className="setup-button" aria-live="polite" disabled={disabled || !draft.trim()}>
                <SendHorizontal {...icon} />{sending ? "Sending…" : pending ? "Retry send" : "Send"}
              </button>
            </div>
          </div>
        </form> : <p className="messages-muted">You have read-only access to this board.</p>}
      </footer>
    </section>
    {dialog && <MessageDialog key={dialog.kind} state={dialog} board={board} busy={busy}
      error={error} change={changeDialog} run={run} creation={creation} discardCreation={discardCreation} />}
  </div>;
}
