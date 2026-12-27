import type { BoardCommand, BoardView, ChatMessage, ChatPerson } from "@nutshell/core/messaging";
import { canInWorkspace } from "@nutshell/core/workspace-access";
import { X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { canDelete, canSend, groupRequest, recipient, type GroupRequest } from "./message-api";

export type DialogState =
  | { kind: "direct" | "create" | "members" | "leave" }
  | { kind: "remove"; person: ChatPerson; invited: boolean }
  | { kind: "edit" | "delete"; message: ChatMessage };

const titles = {
  direct: "New direct message", create: "New group", members: "Group members",
  remove: "Remove participant", leave: "Leave group", edit: "Edit message", delete: "Delete message",
};

export function personName(person: ChatPerson) {
  return "GitHub user " + person.githubId;
}

function ChoosePerson({ people, invite, choose }: {
  people: ChatPerson[]; invite: boolean; choose: (userId: string) => void;
}) {
  const [personId, setPersonId] = useState("");
  const selected = people.some(person => person.userId === personId) ? personId : "";
  if (!people.length) return <p>No other teammates are available.</p>;
  return <form onSubmit={event => { event.preventDefault(); if (selected) choose(selected); }}>
    <label>Teammate
      <select required value={selected} onChange={event => setPersonId(event.currentTarget.value)}>
        <option value="">Choose a teammate</option>
        {people.map(person => <option key={person.userId} value={person.userId}>{personName(person)}</option>)}
      </select>
    </label>
    <button className="setup-button" disabled={!selected}>{invite ? "Invite to group" : "Start conversation"}</button>
  </form>;
}

export function MessageDialog({ state, board, busy, error, change, run, creation, discardCreation }: {
  state: DialogState; board: BoardView; busy: boolean; error: string;
  change: (dialog: DialogState | null) => void; run: (command: BoardCommand) => void;
  creation: GroupRequest | null; discardCreation: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [name, setName] = useState(state.kind === "members" ? board.room.name : "");
  const [text, setText] = useState(state.kind === "edit" ? state.message.body ?? "" : "");
  useEffect(() => {
    const element = ref.current!;
    element.showModal();
    return () => element.close();
  }, []);
  const roomId = board.room.id;
  const others = board.people.filter(person => person.userId !== board.viewer.userId);
  const inGroup = board.room.kind === "group" && canSend(board);
  const manage = inGroup && canInWorkspace(board.role, "manage-group", { participant: true, groupLead: board.lead });
  const current = "message" in state ? board.messages.find(row => row.sequence === state.message.sequence
    && row.version === state.message.version && row.body !== null) : undefined;
  const memberRow = (person: ChatPerson, invited: boolean) => {
    const own = person.userId === board.viewer.userId;
    return <li key={person.userId}>
      <span>{personName(person)}{own ? " (you)" : ""}</span>
      {manage && !own && <button className="quiet-button" aria-label={(invited ? "Revoke invitation for " : "Remove ") + personName(person)}
        onClick={() => change({ kind: "remove", person, invited })}>{invited ? "Revoke" : "Remove"}</button>}
    </li>;
  };
  return <dialog ref={ref} className="message-dialog" aria-labelledby="message-dialog-title"
    data-destructive={state.kind === "leave" || state.kind === "remove" || state.kind === "delete"}
    onCancel={event => { event.preventDefault(); if (!busy) change(null); }}>
    <header>
      <h2 id="message-dialog-title">{titles[state.kind]}</h2>
      <button className="quiet-button" aria-label="Close" onClick={() => change(null)} disabled={busy}>
        <X aria-hidden size={16} strokeWidth={1.5} />
      </button>
    </header>
    <fieldset disabled={busy}>
      {state.kind === "direct" && canInWorkspace(board.role, "contact") && <>
        <p>Only you and your teammate can read this conversation. It closes for both of you if either person leaves the workspace, is removed or becomes a Viewer.</p>
        <ChoosePerson people={others} invite={false} choose={userId => run({ action: "direct", userId })} />
      </>}
      {state.kind === "create" && canInWorkspace(board.role, "create-group") && <>
        <p>Start an invitation-only conversation. New members can read messages sent after they join.</p>
        {creation && !busy && <p>Creation is unconfirmed. Retry the same request to avoid creating a second group. Discarding this request leaves any created group in place.</p>}
        <form onSubmit={event => { event.preventDefault(); run(groupRequest(name, creation)); }}>
          <label>Group name<input required maxLength={64} value={creation?.name ?? name}
            readOnly={!!creation} onChange={event => setName(event.currentTarget.value)} /></label>
          <button className="setup-button" disabled={!creation && !name.trim()}>{creation ? "Retry creation" : "Create group"}</button>
          {creation && <button type="button" className="quiet-button" onClick={discardCreation}>Discard request</button>}
        </form>
      </>}
      {state.kind === "members" && inGroup && <>
        <p>{board.room.name}{manage && " · You lead this group"}</p>
        <ul>{board.members.map(person => memberRow(person, false))}</ul>
        {manage && <>
          {board.invited.length > 0 && <><h3>Invitations</h3><ul>{board.invited.map(person => memberRow(person, true))}</ul></>}
          <ChoosePerson people={others.filter(person => ![...board.members, ...board.invited].some(member => member.userId === person.userId))}
            invite choose={userId => run({ action: "invite", userId, roomId })} />
          <form onSubmit={event => { event.preventDefault(); run({ action: "rename", roomId, name }); }}>
            <label>Group name<input required maxLength={64} value={name} onChange={event => setName(event.currentTarget.value)} /></label>
            <button className="quiet-button" disabled={!name.trim() || name.trim() === board.room.name}>Rename group</button>
          </form>
        </>}
        <button className="quiet-button messages-leave" onClick={() => change({ kind: "leave" })}>Leave group</button>
      </>}
      {state.kind === "leave" && inGroup && <>
        <p>Leave {board.room.name}? You will lose this history. Rejoining requires a new invitation.</p>
        {manage && <p>{board.members.length === 1 ? "The group will close."
          : "The longest-serving member will lead the group. Pending invitations will be revoked."}</p>}
        <button className="setup-button" onClick={() => run({ action: "leave", roomId })}>Confirm leave</button>
      </>}
      {state.kind === "remove" && manage && ((state.invited ? board.invited : board.members).some(person => person.userId === state.person.userId)
        ? <>
          <p>{state.invited ? "Revoke the invitation for " : "Remove "}{personName(state.person)} from {board.room.name}?</p>
          {!state.invited && <p>They will lose access to this conversation.</p>}
          <button className="setup-button" onClick={() => run({ action: "remove", roomId, userId: state.person.userId,
            expectedState: state.invited ? "invited" : "joined" })}>Confirm removal</button>
        </> : <p role="alert">Group membership changed. Close this window and review the members.</p>)}
      {"message" in state && (!current || !canDelete(board, current)
        ? <p role="alert">The message changed. Close this window and review the conversation.</p>
        : state.kind === "edit" && current.own && canSend(board) ? <form onSubmit={event => {
          event.preventDefault();
          run({ action: "edit", roomId, sequence: current.sequence, version: current.version, body: text, ...recipient(board) });
        }}>
          <label>Message text<textarea required rows={5} maxLength={4000} value={text} onChange={event => setText(event.currentTarget.value)} /></label>
          <button className="setup-button" disabled={!text.trim() || text.trim() === current.body}>Save edit</button>
        </form> : <>
          <p>Delete this message for everyone in this conversation?</p>
          <blockquote dir="auto">{current.body}</blockquote>
          <button className="setup-button" onClick={() => run({ action: "delete", roomId, sequence: current.sequence, version: current.version })}>
            Confirm deletion
          </button>
        </>)}
    </fieldset>
    {error && <p role="alert">{error}</p>}
  </dialog>;
}
