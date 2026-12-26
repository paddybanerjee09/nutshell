"use client";

import type { VisualState } from "@nutshell/core/visual-history";
import { Maximize2, X } from "lucide-react";
import Image from "next/image";
import { useId, useRef, useState } from "react";
import "./evidence-preview.css";

export function EvidencePreview({ repositoryId, evidence, label }: {
  repositoryId: string;
  evidence: VisualState["evidence"];
  label: string;
}) {
  const title = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [naturalSize, setNaturalSize] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [originalLoaded, setOriginalLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const src = "/api/repos/" + encodeURIComponent(repositoryId) + "/evidence/" + encodeURIComponent(evidence.asset_id);
  const { width, height } = evidence.viewport;
  const description = label + " · " + evidence.state + " · " + evidence.route;
  const missing = <p role="status">Evidence unavailable</p>;

  return <div className="evidence-preview">
    {failed ? missing : <button className="evidence-thumbnail" type="button" disabled={!loaded} aria-haspopup="dialog"
      aria-label={"Enlarge " + description} onClick={() => {
        setExpanded(true);
        dialog.current?.showModal();
      }}>
      <Image src={src + "?size=thumbnail"} unoptimized width={width} height={height} alt={description} referrerPolicy="no-referrer"
        onLoad={() => setLoaded(true)} onError={() => setFailed(true)} />
      {loaded ? <Maximize2 size={16} strokeWidth={1.5} aria-hidden="true" /> : <span>Loading image…</span>}
    </button>}
    <dialog ref={dialog} className="evidence-dialog" aria-labelledby={title} onClose={() => {
      setExpanded(false);
      setNaturalSize(false);
      setOriginalLoaded(false);
    }}>
      <header>
        <strong id={title}>{description} · {width} × {height}</strong>
        {!failed && <button type="button" disabled={!originalLoaded} onClick={() => setNaturalSize(value => !value)}>
          {naturalSize ? "Fit image" : "Actual size"}
        </button>}
        <button type="button" onClick={() => dialog.current?.close()}>
          <X size={16} strokeWidth={1.5} aria-hidden="true" />Close
        </button>
      </header>
      {expanded && (failed ? missing : <div data-natural={naturalSize} tabIndex={0} role="region" aria-label="Enlarged image">
        {!originalLoaded && <span role="status">Loading full image…</span>}
        <Image src={src} unoptimized width={width} height={height} loading="eager" alt={description}
          referrerPolicy="no-referrer" onLoad={() => setOriginalLoaded(true)} onError={() => setFailed(true)} />
      </div>)}
    </dialog>
  </div>;
}
