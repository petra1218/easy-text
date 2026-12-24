// Keyboard shortcuts.
//
// The quick strip owns almost nothing — its own field handles Enter and Esc.
// The history view owns list navigation and the note commands. Ctrl+, opens
// Settings from anywhere.

import {
  archiveNotes,
  copyNotes,
  deleteNotes,
  duplicateNotes,
  filterToSectionIndex,
  mergeNotes,
  navigateTo,
  openHistory,
  openSettings,
  startEditing,
  toggleImportant,
  undo,
} from "./actions";
import { closeCheatSheet, isCheatSheetOpen, toggleCheatSheet } from "./cheatsheet";
import { isComposing, isTextField } from "./dom";
import { isConfirmOpen } from "./confirm";
import { handleMenuKey } from "./menu";
import { isDesktop } from "./platform";
import { invalidate } from "./render";
import {
  clearSelection,
  focusFirstVisible,
  moveFocus,
  selectAllVisible,
  targetIds,
} from "./selection";
import { ui } from "./ui";

function focusField(id: string): void {
  document.getElementById(id)?.focus();
}

function clearQuery(): void {
  ui.query = "";
  const search = document.getElementById("search");
  if (search instanceof HTMLInputElement) search.value = "";
  invalidate();
}

function onKeyDown(e: KeyboardEvent): void {
  // autofill and some IMEs dispatch keydown events without a key
  if (ui.pill || !e.key || isComposing(e)) return;
  // an open menu owns the keyboard: nothing may act on the view behind it
  if (handleMenuKey(e)) return;

  const inField = isTextField(e.target);
  const mod = e.ctrlKey || e.metaKey;
  const key = e.key.toLowerCase();

  if (mod && !e.shiftKey && key === "z") {
    if (inField) return; // text fields keep their own undo
    e.preventDefault();
    undo();
    return;
  }

  // Esc dismisses the cheat sheet before it does anything else
  if (isCheatSheetOpen()) {
    if (e.key === "Escape" || e.key === "?") {
      e.preventDefault();
      closeCheatSheet();
    }
    return;
  }

  // ---- quick strip: only the two ways into the history view
  if (ui.view === "quick") {
    if (mod && key === "h") {
      e.preventDefault();
      openHistory();
      return;
    }
    if ((mod && key === "f") || (!inField && e.key === "/")) {
      e.preventDefault();
      openHistory(true);
      return;
    }
    if (!inField && e.key === "?") {
      e.preventDefault();
      toggleCheatSheet();
    }
    return;
  }

  if (ui.view === "settings") {
    if (e.key === "Escape") {
      e.preventDefault();
      navigateTo(ui.returnView);
    }
    return;
  }

  // ---- history view
  if (mod && key === "f") {
    e.preventDefault();
    focusField("search");
    return;
  }
  if (mod && key === "h") {
    e.preventDefault();
    navigateTo("quick");
    return;
  }

  if (inField) return;

  if (e.key === "/") {
    e.preventDefault();
    focusField("search");
    return;
  }

  if (e.key === "?") {
    e.preventDefault();
    toggleCheatSheet();
    return;
  }

  // Ctrl+1…9 filters to a section (by physical key, so Shift layouts still work)
  const digit = /^Digit([1-9])$/.exec(e.code);
  if (mod && !e.altKey && digit) {
    e.preventDefault();
    filterToSectionIndex(Number(digit[1]) - 1);
    return;
  }

  if (e.key === "Escape") {
    if (ui.query) {
      clearQuery();
      return;
    }
    if (ui.selected.size > 0 || ui.focusedId !== null) {
      clearSelection();
      invalidate("selection");
      return;
    }
    e.preventDefault();
    navigateTo("quick");
    return;
  }

  if (e.key === "ArrowDown") {
    e.preventDefault();
    if (!ui.focusedId) focusFirstVisible();
    else moveFocus(1, e.shiftKey);
    return;
  }
  if (e.key === "ArrowUp") {
    e.preventDefault();
    moveFocus(-1, e.shiftKey);
    return;
  }

  const ids = targetIds();
  if (ids.length === 0) {
    // typing with nothing selected goes to the search box
    if (e.key.length === 1 && !mod && !e.altKey) focusField("search");
    return;
  }

  const inBin = ui.filter.kind === "archive" || ui.filter.kind === "trash";

  if (e.key === "Enter") {
    e.preventDefault();
    startEditing(ids[0]);
  } else if (e.key === "Delete" || e.key === "Backspace") {
    e.preventDefault();
    // in the Trash a delete is final
    deleteNotes(ids, { purge: ui.filter.kind === "trash" });
  } else if (mod && e.altKey && key === "c") {
    e.preventDefault();
    void copyNotes(ids, "numbered");
  } else if (mod && key === "c") {
    e.preventDefault();
    void copyNotes(ids, "plain");
  } else if (mod && key === "a") {
    e.preventDefault();
    selectAllVisible();
  } else if (mod && key === "m") {
    e.preventDefault();
    mergeNotes(ids);
  } else if (mod && key === "d") {
    e.preventDefault();
    duplicateNotes(ids);
  } else if (mod && key === "i") {
    e.preventDefault();
    toggleImportant(ids);
  } else if (mod && key === "e" && !inBin) {
    e.preventDefault();
    archiveNotes(ids);
  }
}

/**
 * Browser accelerators that make no sense in the desktop panel (reload,
 * print, find-in-page, view source, …). The webview would otherwise act on
 * them and e.g. reload the panel mid-edit.
 */
function isBrowserAccelerator(e: KeyboardEvent): boolean {
  const mod = e.ctrlKey || e.metaKey;
  const key = e.key.toLowerCase();
  if (e.key === "F5" || e.key === "F3" || e.key === "F7" || e.key === "F12") return true;
  if (mod && (key === "r" || key === "p" || key === "g" || key === "j" || key === "u" || key === "s")) {
    return true;
  }
  if (mod && e.shiftKey && (key === "i" || key === "c" || key === "j")) return !isTextField(e.target);
  return false;
}

export function initKeyboard(): void {
  document.addEventListener("keydown", onKeyDown);
  // Settings opens from anywhere — even inside the composer or an editor,
  // whose own key handlers stop propagation
  window.addEventListener(
    "keydown",
    (e) => {
      if (!ui.pill && !isConfirmOpen() && (e.ctrlKey || e.metaKey) && e.key === ",") {
        e.preventDefault();
        e.stopPropagation();
        openSettings();
      }
    },
    true
  );
  if (isDesktop) {
    window.addEventListener(
      "keydown",
      (e) => {
        if (isBrowserAccelerator(e)) e.preventDefault();
      },
      true
    );
  }
}
