// Native window size per view (desktop).
//
// The quick strip is a content-sized window (SE grip resizes width and
// height); history and settings get the full panel back. While the pill is
// up it owns the window — expanding hands it back to whichever view is showing.

import { platform } from "./platform";
import { ui } from "./ui";

/** Default quick-strip width in logical px (+20% vs the original 300). */
export const QUICK_W = 360;
export const QUICK_H = 76;
/** Floor for the SE grip on the quick strip (logical px). */
export const QUICK_MIN_W = 280;
export const QUICK_MIN_H = 56;
/** No shadow margin: the window is exactly the panel (see .panel.mode-quick). */
const WINDOW_MARGIN = 0;

type Mode = "full" | "quick" | "pill";

let mode: Mode = "full";
let quickWidth = QUICK_W;
let quickHeight = QUICK_H;

function enterQuick(): void {
  mode = "quick";
  platform.quickEnter(quickWidth + WINDOW_MARGIN, quickHeight + WINDOW_MARGIN);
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
  document.querySelector(".panel")?.classList.remove("quick-tall");
  platform.quickExit();
}

/** The quick strip grew (more input rows): resize the window with it. */
export function syncQuickHeight(panelHeight: number): void {
  if (mode !== "quick") return;
  const next = Math.round(panelHeight);
  // Never shrink here — a user vertical drag must stick until they shrink it.
  if (next <= 0 || next <= quickHeight) return;
  quickHeight = next;
  platform.quickEnter(quickWidth + WINDOW_MARGIN, quickHeight + WINDOW_MARGIN);
  syncQuickTallClass();
}

/**
 * After the SE grip finishes: keep both width and height (horizontal +
 * vertical). Mark the panel tall when the HWND is larger than the strip so
 * the gray panel fills the new size instead of leaving a hollow band.
 */
export function finishQuickResize(): void {
  if (mode !== "quick") return;
  quickWidth = Math.max(QUICK_MIN_W, Math.round(window.innerWidth));
  quickHeight = Math.max(QUICK_MIN_H, Math.round(window.innerHeight));
  syncQuickTallClass();
  platform.quickEnter(quickWidth + WINDOW_MARGIN, quickHeight + WINDOW_MARGIN);
}

function syncQuickTallClass(): void {
  const panel = document.querySelector(".panel");
  const bar = document.querySelector<HTMLElement>(".quickbar");
  if (!panel || !bar) return;
  const contentH = Math.ceil(bar.getBoundingClientRect().height);
  panel.classList.toggle("quick-tall", quickHeight > contentH + 8);
}

/** The pill is taking over the window. */
export function enterPillWindow(): void {
  mode = "pill";
  document.querySelector(".panel")?.classList.remove("quick-tall");
}

/** The pill is expanding again: hand the window back to the current view. */
export function leavePillWindow(): void {
  if (ui.view === "quick") {
    enterQuick();
    syncQuickTallClass();
    return;
  }
  mode = "full";
  document.querySelector(".panel")?.classList.remove("quick-tall");
  platform.pillRestore();
  platform.quickExit();
}
