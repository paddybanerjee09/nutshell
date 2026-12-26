"use client";

import type { ConnectionConfirmation } from "@nutshell/core/workspace-access";
import { useEffect, useId, useRef, useState } from "react";
import { GitHubSignIn } from "../login/github-sign-in";
import { useHydrated } from "../use-hydrated";
import { confirmConnection, type ConnectionFailure, type Selection } from "./connection-request";
import "./workspace-access.css";

export function ConnectionProblem({ failure, disconnect = false }: { failure: ConnectionFailure; disconnect?: boolean }) {
  const messages = {
    reauthorize: "GitHub authorization needs to be renewed. Sign in with the linked GitHub account, then try again.",
    denied: disconnect ? "Check your Nutshell Owner role and GitHub repository access."
      : "Check GitHub administrator access to create a workspace. To join one, ask the Owner for an invitation. Only the previous Nutshell Owner can reconnect a workspace. A transferred repository cannot be reconnected.",
    conflict: "The repository connection changed. Review its current status before trying again.",
    unavailable: "GitHub repository access is temporarily unavailable. Try again.",
    unconfirmed: "The connection change could not be confirmed. Check your repositories before trying again.",
  };
  return <>
    <p role="alert">{messages[failure]}</p>
    {failure === "reauthorize" && <GitHubSignIn label="Renew GitHub authorization" />}
  </>;
}

export function ConnectionReview({ repositoryName, selection, cancel, failed }: {
  repositoryName: string; selection: Selection; cancel: () => void; failed: (failure: ConnectionFailure) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const active = useRef<AbortController | null>(null);
  const [pending, setPending] = useState(false);
  const disconnect = selection.action.action === "disconnect";
  function close() {
    if (active.current) return;
    dialog.current?.close();
    cancel();
  }
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => {
      active.current?.abort();
      element.close();
    };
  }, []);

  async function confirm() {
    if (active.current) return;
    const request = new AbortController();
    active.current = request;
    setPending(true);
    const result = await confirmConnection(selection, AbortSignal.any([request.signal, AbortSignal.timeout(22_000)]));
    if (request.signal.aborted) return;
    if (result.status === "connected" || result.status === "disconnected") {
      // Drop the previous connection and its client-side navigation cache.
      window.location.replace(disconnect ? "/app" : "/app/repos/" + selection.repositoryId);
      return;
    }
    failed(result.status);
  }

  return <dialog ref={dialog} aria-labelledby={heading}
    onCancel={event => { event.preventDefault(); close(); }}>
    <h3 id={heading}>{disconnect ? "Disconnect repository" : "Reconnect repository"}</h3>
    <p><strong><bdi>{repositoryName}</bdi></strong> · Connection version {selection.action.connectionEpoch}</p>
    {disconnect ? <>
      <p>Everyone, including you, will lose access immediately. Pending invitations and agent credentials will stop working.</p>
      <p>Nutshell keeps the old workspace records, but no one can open them. Reconnecting starts an empty workspace.</p>
    </> : <>
      <p>This starts an empty workspace. Previous tasks, messages, drafts and other records stay in Nutshell but remain inaccessible.</p>
      <p>Index the repository again, invite teammates again and issue new agent credentials as needed.</p>
    </>}
    <p>Reconnection requires the same linked Nutshell Owner and current GitHub administrator access. Transferred repositories cannot be reconnected.</p>
    <p>Your GitHub repository and App installation stay unchanged.</p>
    {pending && <p role="status">{disconnect ? "Disconnecting repository…" : "Reconnecting repository…"}</p>}
    <div className="access-actions">
      <button className="quiet-button" type="button" onClick={close} disabled={pending}>Cancel</button>
      <button className={disconnect ? "setup-button destructive" : "setup-button"} type="button" onClick={() => void confirm()} disabled={pending}>
        {disconnect ? "Confirm disconnection" : "Confirm reconnection"}
      </button>
    </div>
  </dialog>;
}

export function RepositoryConnection({ repositoryId, repositoryName, confirmation }: {
  repositoryId: string; repositoryName: string; confirmation: ConnectionConfirmation;
}) {
  const [review, setReview] = useState(false);
  const [error, setError] = useState<ConnectionFailure | null>(null);
  const hydrated = useHydrated();
  const heading = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  return <section id="repository-connection" tabIndex={-1} className="workspace-access repository-setup" aria-labelledby={heading}>
    <h2 id={heading}>Repository connection</h2>
    <p>Disconnecting ends access for everyone in this workspace. Your repository and GitHub App installation stay in place.</p>
    {error ? <>
      <ConnectionProblem failure={error} disconnect />
      {(error === "unconfirmed" || error === "conflict") &&
        <a className="back-link" href={"/app/repos/" + encodeURIComponent(repositoryId)}>Review connection again</a>}
      <a className="back-link" href="/app">Check repositories</a>
    </> : <button type="button" className="setup-button destructive" ref={trigger} aria-haspopup="dialog" disabled={!hydrated}
      onClick={() => setReview(true)}>Disconnect repository</button>}
    {review && <ConnectionReview repositoryName={repositoryName}
      selection={{ repositoryId, sessionRef: confirmation.sessionRef, action: { action: "disconnect", connectionEpoch: confirmation.connectionEpoch } }}
      cancel={() => { setReview(false); trigger.current?.focus(); }} failed={failure => { setReview(false); setError(failure); }} />}
  </section>;
}
