"use client";

/**
 * Header search trigger: renders just the button and hotkey listener until opened,
 * dynamically importing `SearchDialog` only on first click or Cmd/Ctrl+K.
 */

import dynamic from "next/dynamic";
import { useEffect, useState } from "react";

const SearchDialog = dynamic(
  () => import("./SearchDialog").then((mod) => mod.SearchDialog),
  { ssr: false },
);

export function SearchPalette() {
  const [open, setOpen] = useState(false);
  const [mounted, setMounted] = useState(false);

  function openSearch() {
    setMounted(true);
    setOpen(true);
  }

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        openSearch();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <>
      <button
        type="button"
        className="search-trigger"
        onClick={openSearch}
        aria-haspopup="dialog"
      >
        <span aria-hidden="true">⌕</span>
        <span className="search-trigger__label">Search</span>
        <kbd className="kbd">⌘K</kbd>
      </button>
      {mounted ? <SearchDialog open={open} onOpenChange={setOpen} /> : null}
    </>
  );
}
