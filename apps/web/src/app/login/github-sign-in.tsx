"use client";

import { useRef, useState } from "react";
import { useHydrated } from "../use-hydrated";
import { githubFailure, requestGitHubSignIn } from "./github-sign-in-request";
import { ClearTaskReturn } from "./task-return-link";
import { clearTaskReturn } from "./task-return";

export function GitHubSignIn({ initialFailure = null, label = "Continue with GitHub", variant = "quiet" }: {
  initialFailure?: string | null;
  label?: string;
  variant?: "setup" | "quiet";
}) {
  const hydrated = useHydrated();
  const control = useRef<HTMLButtonElement>(null);
  const running = useRef(false);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState(initialFailure);

  async function signIn() {
    if (running.current) return;
    running.current = true;
    setFailure(null);
    setPending(true);
    try {
      const destination = await requestGitHubSignIn(window.location.origin);
      if (control.current?.isConnected) window.location.assign(destination);
    } catch {
      clearTaskReturn();
      running.current = false;
      setPending(false);
      setFailure(githubFailure("unavailable"));
    }
  }

  return (
    <>
      <button ref={control} className={variant === "quiet" ? "quiet-button" : "setup-button"}
        type="button" disabled={!hydrated} aria-disabled={pending}
        onClick={() => void signIn()}>
        {pending ? "Connecting to GitHub…" : label}
      </button>
      {pending && <span className="sr-only" role="status">Connecting to GitHub…</span>}
      {failure && <><ClearTaskReturn /><p role="alert">{failure}</p></>}
    </>
  );
}
