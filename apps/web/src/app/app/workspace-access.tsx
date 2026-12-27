"use client";

import { inviteRoles, type InviteRole, type WorkspaceAccess, type WorkspaceCommand, type WorkspaceInvite, type WorkspaceRole } from "@nutshell/core/workspace-access";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition, type ReactNode } from "react";
import { useHydrated } from "../use-hydrated";
import { workspaceAccessRequest } from "./workspace-access-request";
import "./workspace-access.css";

type Repository = { repositoryId: string; repositoryName: string };
type Grant = { sessionRef: string };
type Change = Repository & Grant & { command: WorkspaceCommand; githubId: string; role?: InviteRole };
type Review = (change: Change) => void;
const roles = { owner: "Owner", manager: "Manager", member: "Member", viewer: "Viewer" };
const permissions: Record<WorkspaceRole, string> = {
  owner: "Manages membership, roles and settings, and has Manager permissions.",
  manager: "Can assign work and manage team tasks and notes. Cannot manage access.",
  member: "Can create tasks and notes, edit their own work and complete assigned tasks.",
  viewer: "Can read shared work. Cannot edit, receive assignments or join private conversations.",
};
const actions = {
  invite: ["Create invitation", "Only this GitHub account can accept within seven days. No email is sent.", "Invitation created. Ask your teammate to accept on the Repositories page."],
  accept: ["Accept invitation", "Nutshell will check your linked account and current GitHub read access again.", "Invitation accepted."],
  decline: ["Decline invitation", "You’ll need a new invitation to join later.", "Invitation declined."],
  revoke: ["Revoke invitation", "This invitation will stop working immediately.", "Invitation revoked."],
  role: ["Change role", "The new permissions take effect immediately.", "Role changed."],
  remove: ["Remove member", "Workspace access ends immediately. Rejoining requires a new invitation.", "Member removed."],
  transfer: ["Transfer ownership", "The recipient must be a GitHub administrator. You remain Owner until they accept, then become a Manager.", "Ownership transfer awaiting acceptance."],
  "cancel-transfer": ["Cancel transfer", "You remain Owner. The recipient can no longer accept this transfer.", "Ownership transfer cancelled."],
  "accept-transfer": ["Accept ownership", "You’ll become the sole Owner. The previous Owner becomes a Manager.", "You are now the Owner."],
} satisfies Record<WorkspaceCommand["action"], [string, string, string]>;

function failure(code: number, action: WorkspaceCommand["action"]) {
  if (code === 403) {
    if (action === "invite") return "Couldn’t create the invitation. Check your Owner role, the GitHub user ID and your teammate’s repository read access.";
    if (action === "transfer" || action === "accept-transfer") return "Check the workspace roles and the recipient’s GitHub administrator access.";
    return "Check workspace permissions, the linked GitHub account and current repository read access.";
  }
  if (code === 400) return "Check the GitHub user ID and the selected action.";
  if (code === 409) return "This change conflicts with current access. Review the latest details.";
  if (code === 410) return "This request expired. Ask the Owner for a new one.";
  return "Couldn’t confirm the change. Refresh the page and check access before trying again.";
}

function AccessPanel({ id, title, children }: { id?: string; title: string; children: (review: Review) => ReactNode }) {
  const router = useRouter();
  const hydrated = useHydrated();
  const [change, review] = useState<Change | null>(null);
  const [message, setMessage] = useState<{ error?: boolean; text: string }>();
  const [pending, start] = useTransition();
  const dialog = useRef<HTMLDialogElement>(null);
  const result = useRef<HTMLParagraphElement>(null);
  const focusResult = useRef(false);
  useEffect(() => {
    if (!change) return;
    dialog.current?.showModal();
    dialog.current?.querySelector("h3")?.focus();
  }, [change]);
  useEffect(() => {
    if (!pending && message && focusResult.current) {
      focusResult.current = false;
      result.current?.focus();
    }
  }, [pending, message]);

  function confirm({ command, repositoryId, sessionRef }: Change) {
    dialog.current?.close();
    start(async () => {
      let code = 503;
      try {
        const response = await workspaceAccessRequest({ panel: "people", sessionRef, repositoryId, command },
          AbortSignal.timeout(30_000));
        code = response.ok && (await response.json()).status !== "ok" ? 503 : response.status;
      } catch { /* Refresh even if the outcome is unknown. */ }
      if (code === 200 && command.action === "accept") {
        router.push("/app/repos/" + encodeURIComponent(repositoryId));
        return;
      }
      focusResult.current = true;
      setMessage(code === 200 ? { text: actions[command.action][2] } : { text: failure(code, command.action), error: true });
      router.refresh();
    });
  }

  const content = children(review);
  if (!content && !message) return null;
  return <section className="repository-setup workspace-access" id={id} tabIndex={-1} aria-label={title}>
    <h2>{title}</h2>
    {pending ? <p role="status">Checking workspace access…</p> :
      message && <p ref={result} tabIndex={-1} role={message.error ? "alert" : "status"}>{message.text}</p>}
    <fieldset disabled={!hydrated || pending} hidden={pending}>{content}</fieldset>
    {change && <dialog ref={dialog} aria-labelledby="access-review" onClose={() => review(null)}>
      <h3 id="access-review" tabIndex={-1}>{change.command.action === "invite" ? "Review invitation" : actions[change.command.action][0] + "?"}</h3>
      <p><strong><bdi>{change.repositoryName}</bdi></strong> · GitHub user ID {change.githubId}</p>
      {change.role && <p><strong>{roles[change.role]}</strong> · {permissions[change.role]}</p>}
      <p>{actions[change.command.action][1]}</p>
      <div className="access-actions">
        <button className={["remove", "revoke", "decline"].includes(change.command.action) ? "setup-button destructive" : "setup-button"}
          disabled={pending} onClick={() => confirm(change)}>{actions[change.command.action][0]}</button>
        <button className="quiet-button" onClick={() => dialog.current?.close()}>{change.command.action === "invite" ? "Edit invitation" : "Go back"}</button>
      </div>
    </dialog>}
  </section>;
}

function Expiry({ at }: { at: string }) {
  return <small>Expires <time dateTime={at}>{new Date(at).toUTCString()}</time></small>;
}

export function WorkspaceInvitations({ invitations }: { invitations: (Repository & WorkspaceInvite & Grant)[] | null }) {
  const scope = invitations?.map(invite => invite.id + ":" + invite.sessionRef).join("|");
  return <AccessPanel key={scope} title="Workspace invitations">{review => {
    if (!invitations) return <p role="alert">Invitations are unavailable. Check GitHub access and refresh the page.</p>;
    if (!invitations.length) return null;
    return invitations.map(invite => <div className="access-row" key={invite.id}>
      <div>
        <h3><bdi>{invite.repositoryName}</bdi> · {roles[invite.role]}</h3>
        <p>{permissions[invite.role]}</p>
        <Expiry at={invite.expiresAt} />
      </div>
      <div className="access-actions">{(["accept", "decline"] as const).map(action =>
        <button key={action} className={action === "accept" ? "setup-button" : "quiet-button"}
          onClick={() => review({ ...invite, command: { action, id: invite.id } })}>
          {actions[action][0]}<span className="sr-only"> for {invite.repositoryName}</span>
        </button>)}</div>
    </div>);
  }}</AccessPanel>;
}

function RoleSelect({ role, setRole, target }: { role: InviteRole; setRole: (value: InviteRole) => void; target?: string }) {
  return <label>Nutshell role{target && <span className="sr-only"> for GitHub user {target}</span>}
    <select value={role} onChange={event => setRole(event.target.value as InviteRole)}>
      {inviteRoles.map(value => <option key={value} value={value}>{roles[value]}</option>)}
    </select>
  </label>;
}

type Prepare = (command: WorkspaceCommand, githubId: string, role?: InviteRole) => void;

function InviteForm({ prepare }: { prepare: Prepare }) {
  const [role, setRole] = useState<InviteRole>("member");
  const [githubId, setId] = useState("");
  return <form className="access-invite" onSubmit={event => {
    event.preventDefault();
    prepare({ action: "invite", githubId, role }, githubId, role);
  }}>
    <div>
      <h3>Invite a teammate</h3>
      <p>Ask them to sign in to Nutshell with GitHub and share the numeric ID on their Repositories page.</p>
      <div className="access-actions">
        <label>GitHub user ID
          <input inputMode="numeric" autoComplete="off" required pattern="[1-9][0-9]{0,15}" maxLength={16}
            value={githubId} onChange={event => setId(event.target.value)} />
        </label>
        <RoleSelect role={role} setRole={setRole} />
      </div>
      <p>Invitations expire in seven days. No email is sent.</p>
      <button className="setup-button" disabled={!githubId}>Review invitation</button>
    </div>
    <aside aria-live="polite">
      <h3>{roles[role]} permissions</h3>
      <p>{permissions[role]}</p>
      <details>
        <summary>Compare all four roles</summary>
        {(["owner", ...inviteRoles] as const).map(value => <p key={value}><strong>{roles[value]}</strong> · {permissions[value]}</p>)}
      </details>
    </aside>
  </form>;
}

function Member({ githubId, role, prepare, canTransfer }: { githubId: string; role: InviteRole; prepare: Prepare; canTransfer: boolean }) {
  const [selected, setRole] = useState(role);
  return <div className="access-row" role="group" aria-label={"GitHub user " + githubId}>
    <strong>GitHub ID {githubId} · {roles[role]}</strong>
    <div className="access-actions">
      <RoleSelect role={selected} setRole={setRole} target={githubId} />
      <button className="setup-button" disabled={role === selected}
        onClick={() => prepare({ action: "role", githubId, role: selected }, githubId, selected)}>Change role</button>
      {canTransfer && <button className="quiet-button" onClick={() => prepare({ action: "transfer", githubId }, githubId)}>Transfer ownership</button>}
      <button className="quiet-button destructive" onClick={() => prepare({ action: "remove", githubId }, githubId)}>Remove member</button>
    </div>
  </div>;
}

export function WorkspacePeople({ access, admin, ...repository }: Repository & { access: WorkspaceAccess & Grant; admin: boolean }) {
  const { role, members, invites, transfer, githubId, sessionRef } = access;
  const owner = role === "owner";
  return <AccessPanel key={[githubId, role, sessionRef].join(":")} id="workspace-access" title="Workspace access">{review => {
    const prepare: Prepare = (command, githubId, role) => review({ ...repository, sessionRef, command, githubId, role });
    return <>
      <p>Your Nutshell role · <strong>{roles[role]}</strong> · GitHub user ID {githubId}</p>
      <p>Every role requires current GitHub read access. Joining Nutshell grants no GitHub permissions.</p>
      {transfer && (owner || transfer.githubId === githubId) && <div className="access-row">
        <div>
          <h3>{owner ? "Ownership transfer to GitHub ID " + transfer.githubId : "You’ve been offered ownership"}</h3>
          <p>The recipient must be a GitHub administrator. The current Owner becomes a Manager on acceptance.</p>
          <Expiry at={transfer.expiresAt} />
        </div>
        {owner ? <button className="quiet-button" onClick={() => prepare({ action: "cancel-transfer", id: transfer.id }, transfer.githubId)}>Cancel transfer</button>
          : admin ? <button className="setup-button" onClick={() => prepare({ action: "accept-transfer", id: transfer.id }, githubId)}>Accept ownership</button>
            : <p role="status">Your GitHub account needs repository administrator access to accept.</p>}
      </div>}
      {owner && <>
        <InviteForm prepare={prepare} key={invites.length} />
        {invites.length > 0 && <h3>Pending invitations</h3>}
        {invites.map(invite => <div key={invite.id} className="access-row">
          <div><strong>GitHub ID {invite.githubId} · {roles[invite.role]}</strong><Expiry at={invite.expiresAt} /></div>
          <button className="quiet-button destructive" onClick={() => prepare({ action: "revoke", id: invite.id }, invite.githubId, invite.role)}>
            Revoke invitation<span className="sr-only"> for GitHub user {invite.githubId}</span>
          </button>
        </div>)}
        <h3>Other members</h3>
        {!members.some(member => member.role !== "owner") && <p>No other members yet.</p>}
        {members.map(member => member.role !== "owner" && member.githubId !== githubId &&
          <Member key={member.githubId + member.role} githubId={member.githubId} role={member.role} prepare={prepare} canTransfer={!transfer} />)}
      </>}
    </>;
  }}</AccessPanel>;
}
