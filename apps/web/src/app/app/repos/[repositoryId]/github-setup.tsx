"use client";

import { firstMappingRequest } from "@nutshell/core/fixture-setup-tree";
import type { GitHubSetupReadResult } from "@nutshell/server/github-app";
import { useCallback, useEffect, useId, useRef, useState } from "react";

const unavailable = { status: "unavailable" } as const;
type Proposal = Extract<GitHubSetupReadResult, { status: "ready" }>;
const summaryStyle = { minHeight: "var(--ns-control-hit-size)", cursor: "pointer", overflowWrap: "anywhere" } as const;
const previewStyle = { maxHeight: "min(52vh, 30rem)", overflow: "auto", whiteSpace: "pre-wrap", margin: "0 0 12px" } as const;
const actions = { create: "Create", append: "Append to", upgrade: "Update Nutshell section in" };

export function GitHubSetupProposal({ result, canConfigure, opening, onOpen }: {
  result: Proposal; canConfigure: boolean; opening: boolean; onOpen: () => void;
}) {
  if (!result.files?.length) return <p role="alert">File preview unavailable. Reload before creating a pull request.</p>;
  const upgrade = result.files.some(file => file.action === "upgrade");
  return <>
    <p>{upgrade
      ? "Nutshell is configured. An optional update adds first-pass mapping and visual history guidance to the Nutshell section of AGENTS.md. Your other instructions stay intact."
      : "Review the proposed files before opening a pull request. The default branch changes only after merge."}</p>
    <dl className="setup-revision"><dt>Setup source revision</dt><dd><code>{result.sourceRevision}</code></dd></dl>
    <details className="setup-revision">
      <summary style={summaryStyle}>{upgrade ? "Preview updated instructions" : `Preview proposed files (${result.files.length})`}</summary>
      {result.files.map(file => <details key={file.path} style={{ marginInlineStart: 16 }}>
        <summary style={summaryStyle}>{actions[file.action]} <bdi>{file.path}</bdi></summary>
        <pre style={previewStyle} tabIndex={0} role="region" aria-label={`Proposed text for ${file.path}`}><code>{file.content}</code></pre>
      </details>)}
    </details>
    {canConfigure && result.canConfigure ? <button type="button" className="setup-button" onClick={onOpen} aria-disabled={opening}>
      {opening ? "Opening GitHub pull request…" : upgrade ? "Create instruction update pull request" : "Create setup pull request"}
    </button> : <p>Opening a pull request requires the Nutshell Owner role and GitHub administrator access.</p>}
  </>;
}

export function GitHubMappingRequest({ repositoryId, sourceRevision }: { repositoryId: string; sourceRevision: string }) {
  const field = useRef<HTMLTextAreaElement>(null);
  const [message, setMessage] = useState("");
  const [copying, setCopying] = useState(false);
  if (!/^[1-9]\d{0,15}$/u.test(repositoryId) || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(sourceRevision)) {
    return <p role="alert">Refresh setup to verify the mapping target.</p>;
  }
  const request = "Target GitHub repository ID " + repositoryId + ". Nutshell observed revision " + sourceRevision +
    ". If HEAD differs, verify the intended base before proceeding.\n\n" + firstMappingRequest;
  async function copy() {
    if (copying) return;
    setCopying(true);
    try {
      await navigator.clipboard.writeText(request);
      setMessage("Mapping request copied.");
    } catch {
      field.current?.focus();
      field.current?.select();
      setMessage("Copy the selected request with Ctrl+C or ⌘C.");
    } finally {
      setCopying(false);
    }
  }
  return <details className="setup-revision">
    <summary style={summaryStyle}>Map this repository with your coding agent</summary>
    <p>Open this checkout in an authorized coding session with the Nutshell CLI installed. Paste this request to review the Product Map and record approved baselines.</p>
    <textarea ref={field} aria-label="First mapping pass request" readOnly rows={10} value={request}
      style={{ width: "100%", resize: "vertical", background: "var(--ns-code-surface)", color: "var(--ns-text)",
        font: "var(--ns-font-size-ui)/1.6 var(--ns-font-mono)", border: "1px solid var(--ns-border-alt)",
        borderRadius: "var(--ns-radius-input)", padding: 12, marginBlockEnd: 8 }} />
    <button className="setup-button" type="button" disabled={copying} onClick={() => void copy()}>Copy mapping request</button>
    <p role="status">{message}</p>
    <p>Copying starts no agent and grants no access. Keep credentials out of chat. Verify mappings before uploading private images.</p>
  </details>;
}

type SetupProps = { repositoryId: string; canConfigure: boolean; sessionRef: string };

export function GitHubSetup(props: SetupProps) {
  return <RepositorySetup key={props.sessionRef} {...props} />;
}

function RepositorySetup({ repositoryId, canConfigure, sessionRef }: SetupProps) {
  const heading = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const focusResult = useRef(false);
  const endpoint = "/api/repos/" + encodeURIComponent(repositoryId) + "/github-setup";
  const [result, setResult] = useState<GitHubSetupReadResult | null>(null);
  const [opening, setOpening] = useState(false);

  const observe = useCallback(async (callerSignal?: AbortSignal) => {
    const timeout = AbortSignal.timeout(90_000);
    const signal = callerSignal ? AbortSignal.any([callerSignal, timeout]) : timeout;
    try {
      const response = await fetch(endpoint, { cache: "no-store", signal });
      const observed = await response.json() as GitHubSetupReadResult;
      if (!callerSignal?.aborted) setResult(observed);
    } catch {
      if (!callerSignal?.aborted) setResult(unavailable);
    }
  }, [endpoint]);

  useEffect(() => {
    const request = new AbortController();
    void observe(request.signal);
    return () => request.abort();
  }, [observe]);

  useEffect(() => {
    if (!focusResult.current || opening || !result) return;
    focusResult.current = false;
    headingRef.current?.focus({ preventScroll: true });
  }, [opening, result]);

  async function open() {
    if (opening || !canConfigure || result?.status !== "ready" || !result.canConfigure || !result.files?.length) return;
    focusResult.current = true;
    setOpening(true);
    try {
      const response = await fetch(endpoint, {
        method: "POST", cache: "no-store", signal: AbortSignal.timeout(90_000),
        headers: { "Content-Type": "application/json", "x-nutshell-session": sessionRef },
        body: JSON.stringify({ sourceRevision: result.sourceRevision }),
      });
      setResult(await response.json() as GitHubSetupReadResult);
    } catch {
      setResult(unavailable);
    } finally {
      setOpening(false);
    }
  }

  function refresh() {
    focusResult.current = true;
    setResult(null);
    void observe();
  }

  return <section className="repository-setup" aria-labelledby={heading} aria-busy={!result || opening}>
    <h2 id={heading} ref={headingRef} tabIndex={-1}>Repository setup</h2>
    {!result && <p role="status">Checking GitHub setup…</p>}
    {result?.status === "ready" && <GitHubSetupProposal result={result} canConfigure={canConfigure} opening={opening} onOpen={() => void open()} />}
    {result?.status === "awaiting_merge" && <>
      <p role="status">Setup pull request awaiting merge.</p>
      <p><a className="back-link" href={result.url}>Open GitHub pull request #{result.number}</a></p>
      <dl className="setup-revision">
        <dt>Original base revision</dt><dd><code>{result.sourceRevision}</code></dd>
        <dt>Proposed revision</dt><dd><code>{result.head}</code></dd>
      </dl>
    </>}
    {result?.status === "configured" && <>
      <p role="status">Nutshell files found on GitHub.</p>
      <dl className="setup-revision"><dt>Observed revision</dt><dd><code>{result.sourceRevision}</code></dd></dl>
    </>}
    {(result?.status === "configured" || (result?.status === "ready" && result.files?.some(file => file.action === "upgrade"))) &&
      <GitHubMappingRequest key={result.sourceRevision} repositoryId={repositoryId} sourceRevision={result.sourceRevision} />}
    {result?.status === "stale" && <>
      <p role="alert">GitHub moved to a new revision. Refresh before creating the proposal.</p>
      <dl className="setup-revision"><dt>Current GitHub revision</dt><dd><code>{result.sourceRevision}</code></dd></dl>
    </>}
    {result?.status === "conflict" && <p role="alert">Existing setup files or the proposal changed. Review the repository and refresh setup.</p>}
    {result?.status === "forbidden" && <p role="alert">Creating setup requires the Nutshell Owner role and GitHub administrator access.</p>}
    {result?.status === "unavailable" && <p role="alert">GitHub setup is unavailable. Check your access and refresh setup.</p>}
    {result && result.status !== "ready" && !opening && <button type="button" className="quiet-button" onClick={refresh}>Refresh setup</button>}
  </section>;
}
