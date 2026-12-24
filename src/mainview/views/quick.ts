// The quick-entry strip: one input and two buttons, nothing else.
//
// Enter saves the text as a single note and copies it to the clipboard, then
// clears the input — with no visual or sound feedback. Esc tucks the strip
// into the pill and keeps the draft.

import { recordNote } from "../actions";
import { DRAG_CLASS, fitTextarea, h, isComposing, NO_DRAG_CLASS } from "../dom";
import { closeMenu, isMenuOpen } from "../menu";
import { showQuickMenu } from "../menus";
import { minimizeToPill } from "../pill";
import { isDesktop } from "../platform";
import { syncQuickHeight } from "../windowmode";

/** Rows the input grows to before it scrolls. */
const MAX_ROWS = 5;
/** Matches .quick-input's line-height. */
const LINE_HEIGHT = 18;
/** .quick-input's vertical padding (7px top + 7px bottom). */
const INPUT_PADDING = 14;
const MAX_INPUT_HEIGHT = MAX_ROWS * LINE_HEIGHT + INPUT_PADDING;

export interface QuickView {
  nodes: HTMLElement[];
  /** Put the caret in the input. */
  focus(): void;
}

export function createQuickView(): QuickView {
  const bar = h("div", "quickbar");
  if (isDesktop) bar.classList.add(DRAG_CLASS);

  const ta = h("textarea", `quick-input ${NO_DRAG_CLASS}`);
  ta.id = "composer-input";
  ta.rows = 1;
  ta.placeholder = "随手记一行，回车保存并复制";

  const grow = () => {
    fitTextarea(ta, MAX_INPUT_HEIGHT);
    syncQuickHeight(bar.offsetHeight);
  };

  ta.addEventListener("input", grow);
  ta.addEventListener("keydown", (e) => {
    if (isComposing(e)) return;
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      e.stopPropagation();
      const text = ta.value;
      if (!text.trim()) return;
      void recordNote(text).then((saved) => {
        if (!saved) return;
        ta.value = "";
        ta.style.height = "auto";
        syncQuickHeight(bar.offsetHeight);
      });
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      minimizeToPill();
      return;
    }
    // every other key (Ctrl+H, Ctrl+F, Ctrl+, …) belongs to the global shortcuts
  });
  bar.appendChild(ta);

  const menuBtn = h("button", `iconbtn ${NO_DRAG_CLASS}`, "⋯");
  menuBtn.title = "菜单";
  menuBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    // second click toggles the menu closed instead of re-popping it
    if (isMenuOpen()) {
      closeMenu();
      return;
    }
    const r = menuBtn.getBoundingClientRect();
    showQuickMenu(r.left, r.bottom + 4);
  });
  bar.appendChild(menuBtn);

  const minBtn = h("button", `iconbtn ${NO_DRAG_CLASS}`, "–");
  minBtn.title = "收起为胶囊";
  minBtn.addEventListener("click", () => minimizeToPill());
  bar.appendChild(minBtn);

  return { nodes: [bar], focus: () => ta.focus() };
}
