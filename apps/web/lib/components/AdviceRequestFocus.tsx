"use client";

import { useEffect } from "react";

/** The browser may resolve the fragment before the streamed work item arrives. */
export function AdviceRequestFocus() {
  useEffect(() => {
    if (location.hash !== "#advice-requests" || document.activeElement !== document.body) return;
    const heading = document.getElementById("advice-requests");
    heading?.focus({ preventScroll: true });
    heading?.scrollIntoView({ block: "start", behavior: "instant" });
  }, []);
  return null;
}
