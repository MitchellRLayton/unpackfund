"use client";

import type { MouseEvent } from "react";

/**
 * The first tab stop. The fragment carries the portfolio, so letting the anchor's
 * default `#main` navigation fire would replace it with the skip target's id.
 * Focus the target directly instead and leave `window.location.hash` untouched.
 */
export function SkipLink() {
  function handleClick(event: MouseEvent<HTMLAnchorElement>) {
    event.preventDefault();
    const target = document.getElementById("main");
    if (!target) return;
    if (!target.hasAttribute("tabindex")) target.setAttribute("tabindex", "-1");
    target.focus();
    target.scrollIntoView();
  }

  return (
    <a className="skip-link" href="#main" onClick={handleClick}>
      Skip to content
    </a>
  );
}
