// Native window size per view (desktop).
//
// The quick strip is a content-sized window (width may be user-resized from
// the SE grip); history and settings get the full panel back. While the pill
// is up it owns the window — expanding hands it back to whichever view is
// showing.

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
  platform.quickExit();
}

/** The quick strip grew (more input rows): resize the window with it. */
export function syncQuickHeight(panelHeight: number): void {
  if (mode !== "quick") return;
  const next = Math.round(panelHeight);
  if (next <= 0 || next === quickHeight) return;
  quickHeight = next;
  platform.quickEnter(quickWidth + WINDOW_MARGIN, quickHeight + WINDOW_MARGIN);
}

/**
 * After the SE grip finishes: keep the new width, snap height back to the
 * strip so a diagonal drag does not leave an empty gray band.
 */
export function finishQuickResize(): void {
  if (mode !== "quick") return;
  quickWidth = Math.max(QUICK_MIN_W, Math.round(window.innerWidth));
  const bar = document.querySelector<HTMLElement>(".quickbar");
  const contentH = bar ? Math.ceil(bar.getBoundingClientRect().height) : quickHeight;
  quickHeight = Math.max(QUICK_MIN_H, contentH);
  platform.quickEnter(quickWidth + WINDOW_MARGIN, quickHeight + WINDOW_MARGIN);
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
