"use client";

import { Download, X } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { useHydrated } from "../use-hydrated";
import { DownloadFailure, prepareDownload, type DownloadSource, type NextFile } from "./download-request";
import "./personal-download.css";

type Props = { source: DownloadSource; sessionRef: string; disabled?: boolean };

function offerFile(file: Blob, filename: string) {
  const url = URL.createObjectURL(file);
  try {
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    anchor.click();
  } finally {
    // Give the browser time to start reading before releasing the URL.
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

export function PersonalDownload(props: Props) {
  // Discard pending reads and continuation tokens on account or conversation change.
  return <DownloadControl key={JSON.stringify([props.sessionRef, props.source])} {...props} />;
}

function DownloadControl({ source, sessionRef, disabled }: Props) {
  const hydrated = useHydrated();
  const active = useRef<AbortController | null>(null);
  const [pending, setPending] = useState(false);
  const [next, setNext] = useState<NextFile>();
  const [feedback, setFeedback] = useState<{ text: string; error?: boolean }>();
  const compact = source.kind === "messages";
  const label = "Download my " + source.kind;
  const hintId = useId();
  const hint = "Only your visible messages in this conversation. Keep the JSON file private.";

  useLayoutEffect(() => {
    function suspend() {
      active.current?.abort();
      active.current = null;
      setPending(false);
      setNext(undefined);
      setFeedback(undefined);
    }
    window.addEventListener("pagehide", suspend);
    return () => {
      window.removeEventListener("pagehide", suspend);
      active.current?.abort();
      active.current = null;
    };
  }, []);

  async function download() {
    if (active.current) {
      active.current.abort();
      active.current = null;
      setPending(false);
      setFeedback({ text: "Download cancelled." });
      return;
    }
    const controller = new AbortController();
    active.current = controller;
    setPending(true);
    setFeedback({ text: "Preparing JSON…" });
    try {
      const result = await prepareDownload(source, sessionRef, controller.signal, next);
      if (controller.signal.aborted) return;
      offerFile(result.file, result.filename);
      const count = result.count + (result.count === 1 ? " record" : " records");
      setFeedback({ text: result.next
        ? "Part " + (next?.part ?? 1) + " prepared with " + count + ". Download the next part to continue."
        : count + " prepared. Check your browser’s downloads." });
      setNext(result.next);
    } catch (error) {
      if (!controller.signal.aborted) setFeedback({ error: true,
        text: error instanceof DownloadFailure ? error.message : "Couldn’t prepare this file. Try again." });
    } finally {
      if (active.current === controller) {
        active.current = null;
        setPending(false);
      }
    }
  }

  const action = pending ? "Cancel download" : next ? label + " · Part " + next.part : label;
  const Icon = pending ? X : Download;
  return <div className="personal-download">
    <button className={compact ? "quiet-button" : "setup-button"} type="button"
      disabled={!hydrated || (!pending && disabled)} onClick={() => void download()}
      aria-label={action} aria-describedby={compact && !pending ? hintId : undefined}
      title={compact ? action + (pending ? "" : ". " + hint) : undefined}>
      <Icon aria-hidden size={16} strokeWidth={1.5} />
      {(!compact || next) && action}
    </button>
    {compact && <span id={hintId} className="sr-only">{hint}</span>}
    {next && !pending && <button className="quiet-button" type="button" onClick={() => {
      setNext(undefined);
      setFeedback(undefined);
    }}>Start over</button>}
    {feedback && <span role={feedback.error ? "alert" : "status"}>{feedback.text}</span>}
  </div>;
}
