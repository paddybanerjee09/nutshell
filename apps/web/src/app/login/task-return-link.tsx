"use client";

import { useEffect } from "react";
import { clearTaskReturn, rememberTaskReturn } from "./task-return";

export function ClearTaskReturn() {
  useEffect(clearTaskReturn, []);
  return null;
}

export function TaskReturnLink({ repositoryId, taskId, signedIn }: {
  repositoryId: string; taskId: string; signedIn: boolean;
}) {
  return <a className="back-link setup-button" href={signedIn ? "/app" : "/login"} referrerPolicy="no-referrer"
    onClick={event => {
      if (!event.defaultPrevented && event.button === 0 && !event.ctrlKey && !event.shiftKey && !event.altKey && !event.metaKey) {
        rememberTaskReturn(repositoryId, taskId);
      }
    }}>
    {signedIn ? "Confirm GitHub access" : "Sign in to Nutshell"}
  </a>;
}
