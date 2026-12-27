"use client";

import type { VisualEntry, VisualState } from "@nutshell/core/visual-history";
import { useRef, useState } from "react";
import { ScanEye } from "lucide-react";
import { EvidencePreview } from "../evidence-preview";
import { useWorkspaceHistory } from "./workspace-history";
import { baseline, commitUrl, entityStates, stateLabel, visualLabels } from "./visual-state";
import "./workspace-visuals.css";

type Source = { repositoryId: string; repositoryName: string };

export function CommitLink({ repositoryName, revision }: { repositoryName: string; revision: string }) {
  const href = commitUrl(repositoryName, revision);
  return href ? <a href={href} target="_blank" rel="noopener noreferrer"><code>{revision}</code></a> : <code>{revision}</code>;
}

function StatePicker({ states, index, onSelect }: {
  states: VisualState[]; index: number; onSelect: (index: number) => void;
}) {
  if (states.length < 2) return states[0] ? <p>{stateLabel(states[0])}</p> : null;
  return <label className="visual-state-picker">Visual state
    <select value={index} onChange={event => onSelect(Number(event.currentTarget.value))}>
      {states.map((state, i) => <option key={i} value={i}>{stateLabel(state)}</option>)}
    </select>
  </label>;
}

function CaptureFigure({ source, state, label }: { source: Source; state: VisualState; label: string }) {
  const { evidence, status, agentName } = state;
  const details = useRef<HTMLDetailsElement>(null);
  return <figure className="visual-capture">
    <figcaption><strong>{label}</strong><span>{visualLabels[status]}</span></figcaption>
    {status !== "unavailable" && <EvidencePreview repositoryId={source.repositoryId} evidence={evidence} label={label} />}
    <p><time dateTime={evidence.captured_at}>{evidence.captured_at}</time></p>
    {agentName && <button type="button" className="workspace-wikilink" onClick={() => {
      if (!details.current) return;
      details.current.open = true;
      details.current.querySelector("summary")?.focus();
    }}>Agent · <bdi>{agentName}</bdi></button>}
    <details ref={details}>
      <summary>Capture details</summary>
      <dl>
        <dt>Capture revision</dt><dd><CommitLink repositoryName={source.repositoryName} revision={evidence.source_revision} /></dd>
        <dt>State</dt><dd>{evidence.state}</dd>
        <dt>Route or scene</dt><dd><code>{evidence.route}</code></dd>
        <dt>Viewport</dt><dd>{evidence.viewport.width} × {evidence.viewport.height}</dd>
        <dt>Environment</dt><dd>{evidence.environment}</dd>
        {"agent_id" in evidence && <>
          <dt>Agent</dt><dd>{agentName ?? "Attribution unavailable"} · <code>{evidence.agent_id}</code></dd>
          <dt>Method</dt><dd>{evidence.method === "browser" ? "Browser capture" : "File import"}</dd>
          <dt>Declared image digest</dt><dd><code>{evidence.sha256}</code></dd>
          <dt>Declared source digest</dt><dd><code>{evidence.source_digest}</code></dd>
        </>}
      </dl>
    </details>
  </figure>;
}

export function VisualComparison({ source, entry, entries, entityId, truncated, onSelect }: {
  source: Source; entry: VisualEntry; entries: VisualEntry[]; entityId: string;
  truncated: boolean; onSelect: (id: string) => void;
}) {
  const states = entityStates(entry, entityId);
  const [index, setIndex] = useState(0);
  const after = states[index];
  const before = after && baseline(entries, entry, after, truncated);
  return <section className="visual-history" aria-label="Visual evidence">
    {entry.change.nonvisual_reason ? <p><strong>Nonvisual change</strong> · {entry.change.nonvisual_reason}</p>
      : !after || !before ? <p>No visual evidence for this change{entityId ? " and entity" : ""}.</p> : <>
        <h3><ScanEye aria-hidden="true" />Visual comparison</h3>
        <StatePicker states={states} index={index} onSelect={setIndex} />
        <div className="visual-comparison" key={after.evidence.asset_id}>
          {"state" in before
            ? <div>
              <CaptureFigure source={source} state={before.state} label="Before" />
              <button type="button" className="workspace-wikilink" onClick={() => onSelect(before.entry.id)}>
                Previous change · {before.entry.change.summary}
              </button>
            </div>
            : <div className="visual-baseline-message"><strong>Before</strong><p>{before.reason}</p></div>}
          <CaptureFigure source={source} state={after} label={after.status === "matched" ? "After" : "Declared capture"} />
        </div>
      </>}
  </section>;
}

function LatestVisual({ repositoryId, entry, entityId, truncated }: {
  repositoryId: string; entry?: VisualEntry; entityId: string; truncated: boolean;
}) {
  const [index, setIndex] = useState(0);
  if (!entry) return <p>{truncated ? "No change in the loaded history." : "No recorded changes."}</p>;
  const states = entityStates(entry, entityId);
  const state = states[index];
  if (!state) return <p>{entry.change.nonvisual_reason
    ? "Nonvisual change · " + entry.change.nonvisual_reason : "No current evidence for the latest change."}</p>;
  return <>
    <StatePicker states={states} index={index} onSelect={setIndex} />
    {state.status === "matched"
      ? <EvidencePreview key={state.evidence.asset_id} repositoryId={repositoryId} evidence={state.evidence} label="Latest indexed capture" />
      : <p>No current evidence. {visualLabels[state.status]}.</p>}
    <p>Indexed at <code title={entry.sourceRevision}>{entry.sourceRevision.slice(0, 10)}</code> · Deployment unknown</p>
  </>;
}

export function MapVisual({ repositoryId, entityId, fetchEntity, onOpenHistory }: {
  repositoryId: string; entityId: string; fetchEntity: boolean; onOpenHistory: (entityId: string, changeId?: string) => void;
}) {
  const history = useWorkspaceHistory(fetchEntity ? entityId : undefined);
  const resource = history?.resource;
  const data = resource?.state === "ready" && "repositoryName" in resource.data ? resource.data : null;
  const latest = data?.entries.find(entry => entry.change.entity_ids.includes(entityId));
  return <section className="visual-map" aria-label="Indexed visual state">
    <h3>Latest change</h3>
    {(!resource || resource.state === "loading") && <p role="status">Loading visual state…</p>}
    {resource?.state === "unavailable" && <p role="status">Visual history unavailable.</p>}
    {resource?.state === "outdated" && <p role="status">The index changed. Reload the workspace.</p>}
    {data && (data.status !== "current"
      ? <p role="status">The index is out of date. Sync this repository to check the latest state.</p>
      : data.missingUpdates === null
        ? <p role="status">Source comparison unavailable. Earlier captures are in History.</p>
        : data.missingUpdates.includes(entityId)
          ? <p role="status"><strong>Source needs review.</strong> Ask your coding agent to check the mapped files and record the change. Earlier captures are in History.</p>
          : <LatestVisual key={latest?.id} repositoryId={repositoryId} entityId={entityId} entry={latest} truncated={data.truncated} />)}
    <div className="workspace-graph-detail-actions">
      <button type="button" onClick={() => onOpenHistory(entityId, latest?.id)}>View visual timeline</button>
    </div>
  </section>;
}
