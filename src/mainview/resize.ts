// Resize edges and corners (frameless windows have no native resize chrome).
// History / settings expose every edge. The pill hides them. The quick strip
// keeps only the SE grip so the entry window can be widened.

import type { ResizeDirection } from "../shared/ipc";
import { MIN_WINDOW } from "../shared/types";
import { appRoot, h, NO_DRAG_CLASS } from "./dom";
import { isDesktop, platform } from "./platform";
import { ui } from "./ui";
import { finishQuickResize, QUICK_MIN_H, QUICK_MIN_W } from "./windowmode";

const EDGES: { dir: ResizeDirection; cls: string }[] = [
  { dir: "n", cls: "resize-edge resize-n" },
  { dir: "s", cls: "resize-edge resize-s" },
  { dir: "e", cls: "resize-edge resize-e" },
  { dir: "w", cls: "resize-edge resize-w" },
  { dir: "ne", cls: "resize-edge resize-ne" },
  { dir: "nw", cls: "resize-edge resize-nw" },
  { dir: "se", cls: "resize-edge resize-se" },
  { dir: "sw", cls: "resize-edge resize-sw" },
];

export function attachResizeGrip(panel: HTMLElement): void {
  for (const { dir, cls } of EDGES) {
    const edge = h("div", cls + (isDesktop ? ` ${NO_DRAG_CLASS}` : ""));
    edge.dataset.resize = dir;
    edge.title = "拖拽调整大小";
    edge.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      edge.setPointerCapture(e.pointerId);
      if (isDesktop) resizeWindow(edge, dir);
      else resizeInPage(edge, e, dir);
    });
    panel.appendChild(edge);
  }
}

/**
 * Desktop: the backend runs the platform resize loop (or tracks the cursor);
 * renderer screenX is unreliable on a transparent layered HWND, and
 * grab-anywhere would otherwise steal the gesture.
 */
function resizeWindow(edge: HTMLElement, direction: ResizeDirection): void {
  const ENDINGS = ["pointerup", "pointercancel", "lostpointercapture"] as const;
  const end = () => {
    for (const type of ENDINGS) edge.removeEventListener(type, end);
    platform.windowResizeEnd();
    if (ui.view === "quick" && !ui.pill) finishQuickResize();
  };
  for (const type of ENDINGS) edge.addEventListener(type, end);
  platform.windowResizeStart(direction);
}

/** Browser: the "window" is the #app box in the page. */
function resizeInPage(edge: HTMLElement, start: PointerEvent, direction: ResizeDirection): void {
  const startW = appRoot.clientWidth;
  const startH = appRoot.clientHeight;
  let width = startW;
  let height = startH;
  let raf = 0;
  const quick = ui.view === "quick";
  const minW = quick ? QUICK_MIN_W : MIN_WINDOW.width;
  const minH = quick ? QUICK_MIN_H : MIN_WINDOW.height;

  const east = direction.includes("e");
  const west = direction.includes("w");
  const south = direction.includes("s");
  const north = direction === "n" || direction === "ne" || direction === "nw";

  const move = (e: PointerEvent) => {
    const dx = e.screenX - start.screenX;
    const dy = e.screenY - start.screenY;
    if (east) width = Math.max(minW, Math.round(startW + dx));
    else if (west) width = Math.max(minW, Math.round(startW - dx));
    if (south) height = Math.max(minH, Math.round(startH + dy));
    else if (north) height = Math.max(minH, Math.round(startH - dy));
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      appRoot.style.width = width + "px";
      appRoot.style.height = height + "px";
    });
  };
  const end = () => {
    edge.removeEventListener("pointermove", move);
    edge.removeEventListener("pointerup", end);
    edge.removeEventListener("pointercancel", end);
    if (quick) finishQuickResize();
  };
  edge.addEventListener("pointermove", move);
  edge.addEventListener("pointerup", end);
  edge.addEventListener("pointercancel", end);
}
