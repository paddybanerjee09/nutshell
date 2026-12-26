"use client";

import { useEffect, useEffectEvent } from "react";

export function useInboxRefresh(refresh: () => void, immediate = false) {
  const run = useEffectEvent(() => {
    if (document.visibilityState === "visible") refresh();
  });
  useEffect(() => {
    if (immediate) run();
    const timer = window.setInterval(run, 30_000);
    function restore(event: PageTransitionEvent) {
      if (event.persisted) run();
    }
    document.addEventListener("visibilitychange", run);
    window.addEventListener("focus", run);
    window.addEventListener("pageshow", restore);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", run);
      window.removeEventListener("focus", run);
      window.removeEventListener("pageshow", restore);
    };
  }, [immediate]);
}
