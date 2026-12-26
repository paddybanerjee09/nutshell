"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

// Server requests enforce access independently. Revalidate already-rendered
// live pages too, including tabs restored from the browser's back/forward cache.
export function RefreshWorkspaceAccess({ watch = true }: { watch?: boolean }) {
  const router = useRouter();
  useEffect(() => {
    function refresh() {
      if (document.visibilityState === "visible") router.refresh();
    }
    function restore(event: PageTransitionEvent) {
      if (event.persisted) refresh();
    }
    const timer = watch ? window.setInterval(refresh, 60_000) : undefined;
    window.addEventListener("focus", refresh);
    window.addEventListener("pageshow", restore);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
      window.removeEventListener("pageshow", restore);
    };
  }, [router, watch]);
  return null;
}
