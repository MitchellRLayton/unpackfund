"use client";

import { useCallback, useSyncExternalStore } from "react";

/** The shared portal target inside `<TopBar />`. */
export const TOPBAR_SLOT_ID = "topbar-slot";

/**
 * The top bar's slot, read without a state update.
 *
 * The slot is in the document before a page surface mounts, so the client's first
 * render can find it; the server has no document and renders no portal.
 */
export function useTopbarSlot(): HTMLElement | null {
  const subscribe = useCallback(() => () => {}, []);
  const getSnapshot = useCallback(() => document.getElementById(TOPBAR_SLOT_ID), []);
  const getServerSnapshot = useCallback(() => null, []);
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}
