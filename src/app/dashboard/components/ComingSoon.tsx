"use client";

import React from "react";

/* The pill that marks a feature as not here yet.

   Deliberately not the blue "Beta" pill beside it: beta means you can use it
   and it may break, and this is the opposite claim. A soft mint on a dark
   ground, the app's own accent, reads as a promise rather than a warning. */
export function ComingSoonBadge({ className = "" }: { className?: string }) {
  return (
    <span
      className={`shrink-0 whitespace-nowrap rounded-full border border-accent/25 bg-accent/10 px-2 py-[2px] text-[9px] font-semibold uppercase tracking-wide text-accent ${className}`}
    >
      Coming soon
    </span>
  );
}
