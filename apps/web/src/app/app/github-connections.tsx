"use client";

import { ExternalLink, FolderSearch, RefreshCw } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { flushSync } from "react-dom";
import { useHydrated } from "../use-hydrated";
import { candidateKey, connectNew, findConnections, type ConnectionFailure, type Discovery } from "./connection-request";
import { ConnectionProblem, ConnectionReview } from "./repository-connection";

export function GitHubConnections() {
  const router = useRouter();
  const titleId = useId();
  const hydrated = useHydrated();
  const [data, setData] = useState<Discovery | null>(null);
  const [selection, setSelection] = useState("");
  const [review, setReview] = useState(false);
  const [pending, setPending] = useState<"list" | "connect" | null>(null);
  const [error, setError] = useState<ConnectionFailure | null>(null);
  const active = useRef<AbortController | null>(null);
  const match = data?.candidates.find(item => candidateKey(item) === selection);
  const busy = pending !== null || !hydrated;

  function clearSelection() {
    setData(null);
    setReview(false);
    setSelection("");
    setError(null);
  }

  useEffect(() => {
    function hide() {
      active.current?.abort();
      active.current = null;
      flushSync(() => {
        clearSelection();
        setPending(null);
      });
    }
    window.addEventListener("pagehide", hide);
    return () => {
      window.removeEventListener("pagehide", hide);
      active.current?.abort();
      active.current = null;
    };
  }, []);

  function start(operation: "list" | "connect") {
    const controller = new AbortController();
    active.current = controller;
    setPending(operation);
    return { controller, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(22_000)]) };
  }

  function fail(failure: ConnectionFailure) {
    clearSelection();
    setError(failure);
  }

  async function findRepositories() {
    if (active.current || review) return;
    clearSelection();
    const { controller, signal } = start("list");
    const result = await findConnections(signal);
    if (controller.signal.aborted) return;
    if (result.status === "ready") setData(result);
    else setError(result.status);
    active.current = null;
    setPending(null);
  }

  async function connect(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!match || active.current || review) return;
    if (match.reconnect) {
      setReview(true);
      return;
    }
    const { controller, signal } = start("connect");
    const result = await connectNew(match, signal);
    if (controller.signal.aborted) return;
    if (result.status === "connected") {
      router.push("/app/repos/" + match.repositoryId);
    } else {
      fail(result.status);
    }
    active.current = null;
    setPending(null);
  }

  return <section className="github-connections workspace-access" aria-labelledby={titleId} aria-busy={pending !== null}>
    <h2 id={titleId}>Connect GitHub repository</h2>
    <p>Choose a repository where the Nutshell GitHub App is installed. The first GitHub administrator to connect it becomes its Nutshell Owner.</p>
    <div className="github-connection-actions">
      <button type="button" className={data ? "quiet-button" : "setup-button"} onClick={() => void findRepositories()} disabled={busy}>
        {data ? <RefreshCw aria-hidden /> : <FolderSearch aria-hidden />}
        {pending === "list" ? "Finding GitHub repositories…" : error ? "Retry GitHub discovery"
          : data ? "Refresh GitHub repositories" : "Find GitHub repositories"}
      </button>
      {data && <a className="back-link" href={data.installationUrl}>Install Nutshell on GitHub <ExternalLink aria-hidden /></a>}
    </div>
    {data && <>
      {data.candidates.length ? <form onSubmit={event => void connect(event)}>
        <label>GitHub repository
          <select value={selection} onChange={event => setSelection(event.currentTarget.value)} disabled={busy} required>
            <option value="">Choose a repository</option>
            {data.candidates.map(item => <option key={candidateKey(item)} value={candidateKey(item)}>{item.owner}/{item.name}</option>)}
          </select>
        </label>
        <button type="submit" className="setup-button" disabled={!match || busy} aria-haspopup={match?.reconnect ? "dialog" : undefined}>
          {pending === "connect" ? "Connecting repository…" : match?.reconnect ? "Reconnect repository" : "Connect repository"}
        </button>
      </form> : <p role="status">No private repositories are available through this GitHub App.</p>}
      {match?.reconnect && <p role="status">This repository is disconnected. Reconnecting starts an empty workspace.
        Only its previous Nutshell Owner with current GitHub administrator access can reconnect it.</p>}
      <p>Missing a repository? Check the GitHub App’s repository selection. If installation is awaiting approval, ask your organization owner to approve it, then refresh the list.</p>
    </>}
    {error && <ConnectionProblem failure={error} />}
    {review && match?.reconnect && <ConnectionReview repositoryName={match.owner + "/" + match.name}
      selection={{ repositoryId: String(match.repositoryId), sessionRef: match.reconnect.sessionRef,
        action: { action: "reconnect", installationId: match.installationId, connectionEpoch: match.reconnect.connectionEpoch } }}
      cancel={() => setReview(false)} failed={fail} />}
  </section>;
}
