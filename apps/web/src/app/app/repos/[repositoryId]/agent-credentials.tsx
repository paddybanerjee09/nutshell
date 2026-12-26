"use client";

import type { AgentEvidence } from "@nutshell/core/snapshot";
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react";
import { EvidencePreview } from "./evidence-preview";
import { VisualReviewPanel } from "./visual-review";
import { workspaceAccessRequest, type AgentCommand as Command } from "../../workspace-access-request";
import "./agent-credentials.css";

type Agent = { id: string; name: string; expiresAt: string; revoked: boolean };
type Inventory = { agents: Agent[]; pending: AgentEvidence[]; next?: string };
type Review = { command: Exclude<Command, { action: "issue" }>; subject: string };

function TokenDialog({ token, onClose }: { token: string; onClose: () => void }) {
  const title = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const [message, setMessage] = useState("");
  useEffect(() => {
    const node = dialog.current;
    node?.showModal();
    const hide = () => node?.close();
    window.addEventListener("pagehide", hide);
    return () => window.removeEventListener("pagehide", hide);
  }, []);

  async function copy() {
    try {
      await navigator.clipboard.writeText(token);
      setMessage("Token copied. Clear your clipboard after saving it.");
    } catch {
      field.current?.select();
      setMessage("Copy the selected token with Ctrl+C or ⌘C.");
    }
  }
  return <dialog className="agent-dialog" ref={dialog} aria-labelledby={title} onClose={onClose}>
    <h3 id={title}>Save your agent token</h3>
    <p>Copy it now. You can’t retrieve it after closing this window. Store it privately as <code>NUTSHELL_AGENT_TOKEN</code>.</p>
    <p>Keep it out of project files, command arguments and messages.</p>
    <label>Agent token<input ref={field} type="password" autoComplete="off" readOnly value={token} /></label>
    <p role="status">{message}</p>
    <div className="agent-actions">
      <button type="button" className="setup-button" onClick={() => void copy()}>Copy token</button>
      <button type="button" className="quiet-button" onClick={() => dialog.current?.close()}>Done</button>
    </div>
  </dialog>;
}

function ConfirmRemoval({ review, onConfirm, onClose }: { review: Review; onConfirm: () => void; onClose: () => void }) {
  const title = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const revoke = review.command.action === "revoke";
  const label = revoke ? "Revoke credential" : "Discard upload";
  useEffect(() => { dialog.current?.showModal(); }, []);
  return <dialog className="agent-dialog" ref={dialog} aria-labelledby={title} onClose={onClose}>
    <h3 id={title}>{label}?</h3>
    <p><bdi>{review.subject}</bdi></p>
    <p>{revoke ? "This token will stop working immediately. Existing evidence will remain."
      : "This private image will be removed. Any pending change that refers to it will lose its preview."}</p>
    <div className="agent-actions">
      <button className="quiet-button" type="button" onClick={() => dialog.current?.close()}>Go back</button>
      <button className="setup-button destructive" type="button" onClick={() => { dialog.current?.close(); onConfirm(); }}>{label}</button>
    </div>
  </dialog>;
}

export function AgentCredentials({ repositoryId, repositoryName, sessionRef }: {
  repositoryId: string; repositoryName: string; sessionRef: string;
}) {
  const title = useId();
  const [inventory, setInventory] = useState<Inventory | "unavailable" | null>(null);
  const [status, setStatus] = useState<{ message: string; error?: true }>();
  const [secret, setSecret] = useState("");
  const [review, setReview] = useState<Review>();
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState("");
  const [name, setName] = useState("");
  const [days, setDays] = useState("7");
  const request = useRef<AbortController | null>(null);
  const create = useRef<HTMLButtonElement>(null);
  const result = useRef<HTMLParagraphElement>(null);

  const load = useCallback(async (command?: Command, cursor?: string) => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(45_000)]);
    const scope = { panel: "agents", repositoryId, sessionRef } as const;
    setBusy(true);
    setStatus(undefined);
    setPreview("");
    let applied = false;
    try {
      if (command) {
        const response = await workspaceAccessRequest({ ...scope, command }, signal);
        if (!response.ok) throw new Error();
        const value = await response.json();
        if (controller.signal.aborted) return;
        if (command.action === "issue") {
          if (typeof value.token !== "string" || !value.token) throw new Error();
          setName("");
          setSecret(value.token);
        } else {
          if (value.status !== "ok") throw new Error();
          setStatus({ message: command.action === "revoke" ? "Credential revoked." : "Upload discarded." });
        }
        applied = true;
      }
      const response = await workspaceAccessRequest({ ...scope, cursor }, signal);
      if (controller.signal.aborted) return;
      if ([401, 403, 404, 409].includes(response.status)) {
        setSecret("");
        setReview(undefined);
        setStatus(undefined);
      }
      if (!response.ok) throw new Error();
      const list: Inventory = await response.json();
      if (!Array.isArray(list.agents) || !Array.isArray(list.pending)) throw new Error();
      if (controller.signal.aborted) return;
      setInventory(previous => {
        if (!cursor || !previous || previous === "unavailable" || previous.next !== cursor) return list;
        return { agents: [...previous.agents, ...list.agents], pending: [...previous.pending, ...list.pending], next: list.next };
      });
      if (cursor) {
        setStatus({ message: `Loaded ${list.agents.length} more credentials and ${list.pending.length} more pending uploads.` });
        requestAnimationFrame(() => result.current?.focus());
      }
    } catch {
      if (controller.signal.aborted) return;
      setInventory("unavailable");
      if (command && !applied) setStatus({ error: true, message: command.action === "issue"
        ? "Couldn’t confirm creation. Refresh and revoke any unexpected credential before trying again."
        : "Couldn’t confirm the change. Refresh to check your access and the current status." });
    } finally {
      if (!controller.signal.aborted) {
        setBusy(false);
        if (command && (command.action !== "issue" || !applied)) requestAnimationFrame(() => result.current?.focus());
      }
    }
  }, [repositoryId, sessionRef]);

  useEffect(() => {
    void load();
    return () => request.current?.abort();
  }, [load]);

  function issue(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !name.trim() || !inventory || inventory === "unavailable") return;
    void load({ action: "issue", name: name.trim(), days: Number(days) });
  }

  return <section className="repository-setup agent-access" id="agent-credentials" tabIndex={-1} aria-labelledby={title}>
    <h2 id={title}>Agent credentials</h2>
    <p>Give a coding agent permission to upload private screenshots for <bdi>{repositoryName}</bdi> only. The token cannot change files or publish history.</p>
    <p>Repository ID <code>{repositoryId}</code> · Accepted changes appear after indexing.</p>
    <form onSubmit={issue} className="agent-issue">
      <label>Agent name<input maxLength={64} required autoComplete="off" value={name} onChange={event => setName(event.target.value)} /></label>
      <label>Valid for (days)<input type="number" min={1} max={30} step={1} required value={days} onChange={event => setDays(event.target.value)} /></label>
      <button ref={create} className="setup-button" type="submit"
        disabled={!name.trim() || !inventory || inventory === "unavailable" || busy}>Create credential</button>
    </form>
    {status && <p ref={result} tabIndex={-1} role={status.error ? "alert" : "status"}>{status.message}</p>}
    {inventory === "unavailable" && <p role="alert">Agent credentials and pending uploads are unavailable. Check Owner access and try again.</p>}
    {busy && <p role="status">Checking agent access…</p>}
    {inventory && inventory !== "unavailable" && <div aria-busy={busy}>
      {!inventory.agents.length && <p className="repository-hint">No agent credentials yet.</p>}
      {inventory.agents.map(agent => {
        const expired = Date.parse(agent.expiresAt) <= Date.now();
        return <div key={agent.id} className="agent-row">
          <div>
            <strong><bdi>{agent.name}</bdi></strong> · <code>{agent.id.slice(0, 8)}</code>
            <p>{agent.revoked ? "Revoked" : expired ? "Expired" : "Expires"} {!agent.revoked && <time dateTime={agent.expiresAt}>
              {new Date(agent.expiresAt).toLocaleString()}
            </time>}</p>
          </div>
          {!agent.revoked && !expired && <button className="quiet-button destructive" type="button" disabled={busy}
            onClick={() => setReview({ command: { action: "revoke", id: agent.id }, subject: agent.name + " · " + agent.id })}>
            Revoke<span className="sr-only"> {agent.name}</span>
          </button>}
        </div>;
      })}
      {!busy && <VisualReviewPanel repositoryId={repositoryId} sessionRef={sessionRef} />}
      <h3>Pending uploads</h3>
      <p>{inventory.pending.length ? "Review images before their changes enter the indexed history." : "No uploads awaiting review."}</p>
      {inventory.pending.map(item => <div key={item.asset_id}>
        <div className="agent-row">
          <div>
            <strong><bdi>{item.entity_id}</bdi> · <bdi>{item.state}</bdi></strong>
            <p>{item.route} · {item.viewport.width} × {item.viewport.height} · {item.environment}</p>
            <p>Source <code>{item.source_revision.slice(0, 10)}</code> · Agent <code>{item.agent_id.slice(0, 8)}</code></p>
          </div>
          <div className="agent-actions">
            <button className="setup-button" type="button" disabled={busy} aria-expanded={preview === item.asset_id}
              onClick={() => setPreview(preview === item.asset_id ? "" : item.asset_id)}>
              {preview === item.asset_id ? "Hide preview" : "Preview"}<span className="sr-only"> {item.state}</span>
            </button>
            <button className="quiet-button destructive" type="button" disabled={busy}
              onClick={() => setReview({ command: { action: "discard", assetId: item.asset_id },
                subject: item.entity_id + " · " + item.state + " · " + item.source_revision })}>
              Discard<span className="sr-only"> {item.state}</span>
            </button>
          </div>
        </div>
        {preview === item.asset_id && <EvidencePreview repositoryId={repositoryId} evidence={item} label="Pending upload" />}
      </div>)}
      {inventory.next && <button className="quiet-button" type="button" disabled={busy}
        onClick={() => void load(undefined, inventory.next)}>Load more credentials and uploads</button>}
    </div>}
    <button className="quiet-button" type="button" disabled={busy} onClick={() => void load()}>Refresh uploads</button>
    {secret && <TokenDialog token={secret} onClose={() => {
      setSecret("");
      setStatus({ message: "Credential created. Revoke it if you lost the token." });
      create.current?.form?.querySelector("input")?.focus();
    }} />}
    {review && <ConfirmRemoval review={review} onClose={() => setReview(undefined)} onConfirm={() => void load(review.command)} />}
  </section>;
}
