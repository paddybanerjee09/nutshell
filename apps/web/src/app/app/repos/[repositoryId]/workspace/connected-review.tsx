"use client";

import type { ConnectedProposal } from "@nutshell/core/connected-editor";
import { GitPullRequest } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import {
  completePreview, draftBody, editorRequest, githubPullUrl, matchesReview, proposalReview, reviewedCommand,
  type DraftConflict, type Editing, type EditorScope, type Preview, type Review, type ReviewIssue,
} from "./connected-editor";
import "./connected-review.css";

function ReviewDialog({ title, children, confirmLabel, acknowledgement, close, confirm }: {
  title: string; children: ReactNode; confirmLabel: string; acknowledgement: string;
  close: () => void; confirm: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [approved, setApproved] = useState(false);
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  return <dialog ref={dialog} className="editor-review" aria-labelledby={titleId}
    onCancel={event => { event.preventDefault(); close(); }}>
    <header><h2 id={titleId}>{title}</h2></header>
    <div className="editor-review-content" tabIndex={0}>{children}</div>
    <footer>
      <label><input type="checkbox" checked={approved} onChange={event => setApproved(event.currentTarget.checked)} />
        {acknowledgement}</label>
      <div className="workspace-draft-actions">
        <button type="button" onClick={close}>Cancel</button>
        <button type="button" disabled={!approved} onClick={() => { if (approved) confirm(); }}>{confirmLabel}</button>
      </div>
    </footer>
  </dialog>;
}

function SourceText({ label, source }: { label: string; source: string | null }) {
  return <section>
    <h4>{label}</h4>
    {source === null ? <p>File absent at this revision</p>
      : <pre tabIndex={0} aria-label={label} dir="auto">{source}</pre>}
  </section>;
}

export function ReviewConflict({ path, draft, conflict, save }: {
  path: string; draft: Editing; conflict: DraftConflict;
  save: (path: string, approved: DraftConflict) => Promise<void>;
}) {
  const [reviewing, setReviewing] = useState(false);
  if (!draftBody(path, draft, conflict)) return <>
    <p>{conflict.indexed === false || conflict.source === undefined
      ? "Re-index the latest revision before rebasing. Keep your local text for comparison."
      : "The file appeared or disappeared. Compare the text and save your changes under a different path."}</p>
    {conflict.indexed !== false && typeof conflict.source === "string" &&
      <details><summary>Current repository source</summary><pre>{conflict.source}</pre></details>}
    {conflict.draft && <details><summary>Compare saved draft version {conflict.draft.version}</summary>
      <pre>{conflict.draft.markdown}</pre></details>}
  </>;
  return <>
    <div className="workspace-draft-actions">
      <button type="button" disabled={draft.saving} onClick={() => setReviewing(true)}>Review conflict</button>
    </div>
    {reviewing && <ReviewDialog title="Review conflict" acknowledgement="I’ve compared the revisions"
      confirmLabel="Rebase private draft" close={() => setReviewing(false)}
      confirm={() => { setReviewing(false); void save(path, conflict); }}>
      <h3>{path}</h3>
      <p>Rebasing saves your editor text as a new private version based on the current repository file. GitHub stays unchanged.</p>
      <p>To combine changes, cancel, edit your text, then review it again.</p>
      <p>Current revision <code>{conflict.currentRevision}</code></p>
      <div className="editor-review-pair">
        <SourceText label="Current repository source" source={conflict.source ?? null} />
        <SourceText label="Your draft text" source={draft.markdown} />
      </div>
      {conflict.draft && conflict.draft.markdown !== draft.markdown &&
        <SourceText label={"Latest saved private draft · Version " + conflict.draft.version} source={conflict.draft.markdown} />}
    </ReviewDialog>}
  </>;
}

export function ChangedFiles({ preview }: { preview: Preview }) {
  return <div className="editor-review-files">
    <h3>{preview.files.length} changed {preview.files.length === 1 ? "file" : "files"}</h3>
    {preview.files.map(file => <section key={file.path}>
      <h3>{file.path}</h3>
      <div className="editor-review-pair">
        <SourceText label="Before" source={file.before} />
        <SourceText label="After" source={file.after} />
      </div>
    </section>)}
  </div>;
}

export function ProposalStatus({ proposal, indexedRevision }: { proposal: ConnectedProposal; indexedRevision?: string }) {
  const url = githubPullUrl(proposal.url);
  return <>
    <span role="status">Pull request {proposal.status}</span>
    {url && <a href={url} rel="noreferrer noopener" target="_blank">Open on GitHub</a>}
    <span>Draft version {proposal.draftVersion}</span>
    <span>PR head <code title={proposal.headRevision}>{proposal.headRevision.slice(0, 12)}</code></span>
    <details><summary>Branch and revisions</summary>
      <p>Branch <code>{proposal.branch}</code></p>
      <p>Base <code>{proposal.baseRevision}</code></p>
      <p>Head <code>{proposal.headRevision}</code></p>
      {proposal.mergeRevision && <p>Merge <code>{proposal.mergeRevision}</code></p>}
    </details>
    {proposal.status === "merged" && <span>{proposal.mergeRevision && indexedRevision === proposal.mergeRevision
      ? "Change indexed" : "Check the indexed revision in repository settings."}</span>}
  </>;
}

type Candidate = { request: Review; preview: Preview };
type Status = "loading" | "previewing" | "publishing" | "idle";
const progress = { loading: "Checking pull request…", previewing: "Preparing review…", publishing: "Sending to GitHub…" };

export function ConnectedReview({ path, editor, draft, indexedRevision, flagConflict, source, acceptPublication }: {
  path: string; editor: EditorScope; draft: Editing | null; indexedRevision?: string;
  source: string; acceptPublication: (proposal: ConnectedProposal, source: string) => void;
  flagConflict: (path: string, version: number, conflict: DraftConflict) => void;
}) {
  const endpoint = "/api/repos/" + encodeURIComponent(editor.repositoryId) + "/markdown-proposal";
  const [proposal, setProposal] = useState<ConnectedProposal | null>();
  const [candidate, setCandidate] = useState<Candidate | null>(null);
  const [status, setStatus] = useState<Status>("loading");
  const [error, setError] = useState("");
  const [issues, setIssues] = useState<ReviewIssue[]>([]);
  const active = useRef<AbortController | null>(null);
  const readProposal = useCallback(async () => {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setStatus("loading");
    setError("");
    setIssues([]);
    try {
      const response = await editorRequest(editor, endpoint + "?path=" + encodeURIComponent(path), {
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)]),
      });
      if (!response.ok) throw new Error();
      const result = await response.json() as { status: "ready"; proposal: ConnectedProposal | null };
      if (result.status !== "ready" || (result.proposal && result.proposal.path !== path)) throw new Error();
      if (!controller.signal.aborted) {
        setProposal(result.proposal);
        if (indexedRevision && result.proposal?.status === "merged" && result.proposal.mergeRevision === indexedRevision) {
          acceptPublication(result.proposal, source);
        }
      }
    } catch {
      if (!controller.signal.aborted) {
        setProposal(undefined);
        setError("Couldn’t check the pull request. Refresh its status before proposing changes.");
      }
    } finally {
      if (!controller.signal.aborted) {
        setStatus("idle");
        active.current = null;
      }
    }
  }, [acceptPublication, editor, endpoint, indexedRevision, path, source]);

  useEffect(() => {
    void readProposal();
    return () => {
      active.current?.abort();
      active.current = null;
    };
  }, [readProposal]);

  const request = proposal === undefined ? null : proposalReview(path, draft, proposal);
  const busy = status !== "idle";

  async function submit(approved?: Candidate) {
    if (!request || !draft || busy || active.current || (approved && !matchesReview(request, approved.request))) return;
    const controller = new AbortController();
    active.current = controller;
    setStatus(approved ? "publishing" : "previewing");
    setError("");
    setIssues([]);
    setCandidate(null);
    try {
      const response = await editorRequest(editor, endpoint, {
        method: "POST", headers: { "Content-Type": "application/json" },
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(45_000)]),
        body: JSON.stringify(reviewedCommand(request, approved?.preview)),
      });
      const result = await response.json();
      if (controller.signal.aborted) return;
      if (response.status === 409) {
        if (result.proposal?.path === path || result.proposal === null) setProposal(result.proposal);
        if (result.reason === "source" && result.proposal?.status === "open" && result.currentRevision === request.sourceRevision
          && result.proposal.baseRevision !== request.sourceRevision) {
          setError("The open pull request uses an older base. Resolve it on GitHub, then refresh PR status.");
        } else if (result.reason === "version" || result.reason === "source") flagConflict(path, request.version, result);
        else setError("The pull request changed. Refresh its status and review the files again.");
      } else if (response.status === 422) {
        setError("Resolve the validation issues and save a new draft version.");
        if (Array.isArray(result.issues)) setIssues(result.issues.slice(0, 32));
      } else if (!response.ok) throw new Error();
      else if (!approved) {
        if (!completePreview(result, path, draft.markdown)) throw new Error();
        setCandidate({ request, preview: result });
      } else {
        if (result.proposal?.path !== path || result.status !== result.proposal.status) throw new Error();
        setProposal(result.proposal);
      }
    } catch {
      if (!controller.signal.aborted) {
        if (approved) setProposal(undefined);
        setError(approved ? "The GitHub result is unconfirmed. Refresh PR status before trying again."
          : "Couldn’t prepare a preview. Your private draft is still saved.");
      }
    } finally {
      if (!controller.signal.aborted) {
        active.current = null;
        setStatus("idle");
      }
    }
  }

  if (!draft && !proposal && !error && !busy) return null;
  return <div className="workspace-change-proposal connected-proposal" role="group" aria-label="GitHub changes">
    {draft && <p>Private to you in Nutshell. Saving a draft leaves GitHub unchanged.</p>}
    <div className="workspace-proposal-summary">
      {busy && <span role="status">{progress[status]}</span>}
      {proposal && <ProposalStatus proposal={proposal} indexedRevision={indexedRevision} />}
      <div className="workspace-draft-actions">
        {request && <button type="button" disabled={busy} onClick={() => void submit()}>
          <GitPullRequest size={16} strokeWidth={1.5} aria-hidden />Review changes
        </button>}
        {(proposal || error) && <button type="button" disabled={busy} onClick={() => void readProposal()}>Refresh PR status</button>}
      </div>
    </div>
    {error && <p role="alert">{error}</p>}
    {issues.length > 0 && <ul aria-label="Validation issues">{issues.map((issue, index) =>
      <li key={index}><code>{issue.path}</code> {issue.message}</li>)}</ul>}
    {candidate && matchesReview(request, candidate.request) && <ReviewDialog title="Review pull request"
      acknowledgement="I’ve reviewed these files" confirmLabel={proposal?.status === "open" ? "Update pull request" : "Open pull request"}
      close={() => setCandidate(null)} confirm={() => void submit(candidate)}>
      <p>Confirming sends these files to a GitHub branch in <strong>{editor.repositoryName}</strong> and {proposal?.status === "open" ? "updates the open" : "opens a"} pull request.
        Anyone with repository access can read them. For public repositories, that includes the public.</p>
      <p>Draft version {candidate.request.version} · Base <code>{candidate.request.sourceRevision}</code></p>
      {candidate.request.expectedHead && <p>Current PR head <code>{candidate.request.expectedHead}</code></p>}
      <ChangedFiles preview={candidate.preview} />
    </ReviewDialog>}
  </div>;
}
