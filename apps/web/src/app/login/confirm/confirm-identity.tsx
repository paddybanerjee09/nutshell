"use client";

import { useRef, useState } from "react";
import { SignOut } from "../../app/sign-out";
import { useHydrated } from "../../use-hydrated";
import { clearTaskReturn, consumeTaskReturn } from "../task-return";
import { resolveConfirmation, type ConfirmationAction } from "./request";

export function ConfirmIdentity({ confirmation, linking }: { confirmation: string; linking: boolean }) {
  const hydrated = useHydrated();
  const running = useRef(false);
  const [pending, setPending] = useState<ConfirmationAction | null>(null);
  const [failure, setFailure] = useState<"conflict" | "unavailable" | null>(null);

  async function decide(action: ConfirmationAction) {
    if (running.current) return;
    running.current = true;
    setPending(action);
    if (action === "cancel") clearTaskReturn();
    const status = await resolveConfirmation(confirmation, action);
    if (status === "ready") {
      window.location.replace(consumeTaskReturn() ?? "/app");
      return;
    }
    clearTaskReturn();
    if (status === "cancelled") {
      window.location.replace("/app");
      return;
    }
    setPending(null);
    setFailure(status);
  }

  if (failure === "conflict") return <>
    <p role="alert">This GitHub identity cannot be linked here. Sign out and sign in to the original Nutshell account.</p>
    <SignOut />
    <a className="back-link" href="/app">Back to repositories</a>
  </>;
  if (failure) return <>
    <p role="alert">Couldn’t confirm the result. Return to Nutshell to check your account before trying again.</p>
    <a className="back-link" href="/app">Return to Nutshell</a>
  </>;
  return <div className="identity-actions">
    <button type="button" className="setup-button" disabled={!hydrated} aria-disabled={!!pending}
      onClick={() => void decide("confirm")}>{linking ? "Confirm link" : "Confirm sign-in"}</button>
    <button type="button" className="quiet-button" disabled={!hydrated} aria-disabled={!!pending}
      onClick={() => void decide("cancel")}>Cancel</button>
    <span role="status">{pending && (pending === "confirm" ? "Confirming…" : "Cancelling…")}</span>
  </div>;
}
