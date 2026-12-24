// Native window size per view (desktop).
//
// The quick strip is a fixed-size window; history and settings get the full
// panel back. While the pill is up it owns the window — expanding hands it
// back to whichever view is showing.

import { platform } from "./platform";
import { ui } from "./ui";

/** The quick strip's panel size in logical px (it grows with the input). */
export const QUICK_W = 300;
export const QUICK_H = 52;
/** The native window is the panel plus 8px on each side (see .panel.mode-quick). */
const WINDOW_MARGIN = 16;

type Mode = "full" | "quick" | "pill";

let mode: Mode = "full";
let quickHeight = QUICK_H;

function enterQuick(): void {
  mode = "quick";
  platform.quickEnter(QUICK_W + WINDOW_MARGIN, quickHeight + WINDOW_MARGIN);
}

/** Size the window for the view that is showing (no-op while the pill is up). */
export function applyWindowMode(): void {
  if (mode === "pill") return;
  const want: Mode = ui.view === "quick" ? "quick" : "full";
  if (want === mode) return;
  if (want === "quick") {
    enterQuick();
    return;
  }
  mode = "full";
  platform.quickExit();
}

/** The quick strip grew (more input rows): resize the window with it. */
export function syncQuickHeight(panelHeight: number): void {
  if (mode !== "quick") return;
  const next = Math.round(panelHeight);
  if (next <= 0 || next === quickHeight) return;
  quickHeight = next;
  platform.quickEnter(QUICK_W + WINDOW_MARGIN, quickHeight + WINDOW_MARGIN);
}

/** The pill is taking over the window. */
export function enterPillWindow(): void {
  mode = "pill";
}

/** The pill is expanding again: hand the window back to the current view. */
export function leavePillWindow(): void {
  if (ui.view === "quick") {
    enterQuick();
    return;
  }
  mode = "full";
  platform.pillRestore();
  platform.quickExit();
}
