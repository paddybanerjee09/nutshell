"use client";

import type { VisualEntry, VisualReview } from "@nutshell/core/visual-history";
import { workspaceRequestSchema } from "@nutshell/core/workspace-access";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { EvidencePreview } from "./evidence-preview";
import { baseline, commitUrl, githubRepositoryUrl, stateLabel, visualLabels } from "./workspace/visual-state";
import "./visual-review.css";

type Scope = { repositoryId: string; sessionRef: string };
const validNumber = workspaceRequestSchema.shape.repositoryId;

export async function readVisualReview({ repositoryId, sessionRef }: Scope, pull: string, signal: AbortSignal,
  send: typeof fetch = fetch): Promise<VisualReview | null> {
  if (signal.aborted || !validNumber.safeParse(repositoryId).success || !validNumber.safeParse(pull).success ||
      !/^[A-Za-z0-9_-]{43}$/u.test(sessionRef)) return null;
  try {
    const response = await send("/api/repos/" + repositoryId + "/visual-review?pull=" + pull, {
      method: "GET", credentials: "same-origin", cache: "no-store", redirect: "error", signal,
      headers: { "x-nutshell-session": sessionRef },
    });
    if (!response.ok || response.redirected || response.headers.get("x-nutshell-provider") !== "github") return null;
    const review: VisualReview = await response.json();
    const { history, proposals, baseRevision, headRevision } = review;
    if (signal.aborted || review.pullNumber !== Number(pull) || history.status !== "current" ||
      history.revision !== baseRevision || !commitUrl(history.repositoryName, baseRevision) ||
      !commitUrl(history.repositoryName, headRevision) || !Array.isArray(history.entries) ||
      !Array.isArray(proposals) || proposals.some(entry => entry.sourceRevision !== headRevision) ||
      [...history.entries, ...proposals].some(entry => entry.change.id !== entry.id || !Array.isArray(entry.change.entity_ids) ||
        !Array.isArray(entry.visuals) || !Array.isArray(entry.precedingGaps))) return null;
    return review;
  } catch {
    return null;
  }
}

function Proposal({ repositoryId, review, entry }: { repositoryId: string; review: VisualReview; entry: VisualEntry }) {
  const { history } = review;
  const [index, setIndex] = useState(0);
  const after = entry.visuals[index];
  const before = after && baseline([entry, ...history.entries], entry, after, history.truncated);
  return <>
    <p><strong><bdi>{entry.change.summary}</bdi></strong></p>
    <p><bdi>{entry.change.rationale}</bdi></p>
    {entry.change.nonvisual_reason ? <p>Nonvisual change · <bdi>{entry.change.nonvisual_reason}</bdi></p>
      : !after || !before ? <p>No visual evidence for this change.</p> : <>
        {entry.visuals.length > 1 && <label>Visual state
          <select value={index} onChange={event => setIndex(Number(event.target.value))}>
            {entry.visuals.map((state, i) => <option key={i} value={i}>{stateLabel(state)}</option>)}
          </select>
        </label>}
        <p><bdi>{stateLabel(after)}</bdi></p>
        {after.status !== "matched" ? <p>{visualLabels[after.status]}. Comparison unavailable for this capture.</p> :
          <div className="review-images" key={after.evidence.asset_id}>
            <figure>
              <figcaption>Before</figcaption>
              {"state" in before ? <>
                <EvidencePreview repositoryId={repositoryId} evidence={before.state.evidence} label="Before" />
                <p>Recorded at <code>{before.entry.sourceRevision}</code></p>
              </> : <p>{before.reason === "First recorded appearance" ? "No previous change for this entity." : before.reason}</p>}
            </figure>
            <figure>
              <figcaption>Proposed</figcaption>
              <EvidencePreview repositoryId={repositoryId} evidence={after.evidence} label="Proposed" />
              <p>Source matches the PR head.</p>
            </figure>
          </div>}
      </>}
  </>;
}

export function ReviewResult({ repositoryId, review }: { repositoryId: string; review: VisualReview }) {
  const [index, setIndex] = useState(0);
  const { history, pullNumber, baseRevision, headRevision, proposals } = review;
  const entry = proposals[index];
  const url = githubRepositoryUrl(history.repositoryName);
  return <>
    <p role="status">
      {url && <a href={url + "/pull/" + pullNumber} target="_blank" rel="noopener noreferrer">PR #{pullNumber}</a>}
      {" · "}<strong>Unmerged</strong> · Compare again to check for new commits.
    </p>
    <dl className="setup-revision">
      <dt>Indexed base</dt><dd><code>{baseRevision}</code></dd>
      <dt>PR head</dt><dd><code>{headRevision}</code></dd>
    </dl>
    {proposals.length > 1 && <label>Proposed change
      <select value={index} onChange={event => setIndex(Number(event.target.value))}>
        {proposals.map(({ id, change }, i) => <option key={id} value={i}>{change.summary}</option>)}
      </select>
    </label>}
    {entry ? <Proposal key={entry.id} repositoryId={repositoryId} review={review} entry={entry} />
      : <p>No new change records in this pull request.</p>}
  </>;
}

export function VisualReviewPanel(scope: Scope) {
  const [pull, setPull] = useState("");
  const [result, setResult] = useState<VisualReview | "loading" | "unavailable" | null>(null);
  const request = useRef<AbortController | null>(null);
  function clear() {
    request.current?.abort();
    setResult(null);
  }
  useEffect(() => {
    function hide() { if (document.hidden) clear(); }
    document.addEventListener("visibilitychange", hide);
    window.addEventListener("pagehide", clear);
    return () => {
      request.current?.abort();
      document.removeEventListener("visibilitychange", hide);
      window.removeEventListener("pagehide", clear);
    };
  }, []);
  async function compare(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setResult("loading");
    const data = await readVisualReview(scope, pull, AbortSignal.any([controller.signal, AbortSignal.timeout(45_000)]));
    if (!controller.signal.aborted) setResult(data ?? "unavailable");
  }
  return <details className="visual-review" onToggle={event => { if (!event.currentTarget.open) clear(); }}>
    <summary>Compare a pull request</summary>
    <p>Review an open pull request from this repository against the indexed default branch.</p>
    <form className="agent-actions" onSubmit={compare}>
      <label>Pull request number<input inputMode="numeric" pattern="[1-9][0-9]*" maxLength={16} required autoComplete="off"
        value={pull} onChange={event => { clear(); setPull(event.target.value); }} /></label>
      <button type="submit" className="setup-button" disabled={result === "loading"}>Compare changes</button>
    </form>
    {result === "loading" && <p role="status">Checking revisions on GitHub…</p>}
    {result === "unavailable" && <p role="alert">Comparison unavailable. Check Owner access and the pull request number, then sync the latest revision and try again.</p>}
    {result && typeof result === "object" && <ReviewResult repositoryId={scope.repositoryId} review={result} />}
  </details>;
}
