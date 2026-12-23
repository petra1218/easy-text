// The persisted model: notes state + settings, and how they get saved.
//
// State is a single JSON blob. Changes are debounced (350 ms) and flushed
// early whenever the panel might be about to go away (blur, hide, quit), so
// a quick edit followed by a quit still reaches the disk.

import { mergeSettings } from "../shared/settings";
import type { AppState, OxideSettings } from "../shared/types";
import type { Placement } from "./notes";
import { platform } from "./platform";
import { setSoundsEnabled } from "./sounds";
import { toast } from "./toast";

/** Static facts about this run, filled in at boot. */
export const env = {
  version: "",
  /** Where the data lives, as shown in Settings. */
  dataLocation: platform.isDesktop ? "…" : "localStorage",
  /** Desktop OS ("windows" | "macos" | "linux"), empty in the browser. */
  os: "",
  /** Whether double-tap capture works here (Windows desktop). */
  doubleTap: false,
};

export const store: { state: AppState; settings: OxideSettings } = {
  state: { sections: [], activeSectionId: "" },
  settings: mergeSettings(null),
};

// ---------------------------------------------------------------------------
// Notes persistence
// ---------------------------------------------------------------------------

const SAVE_DELAY_MS = 350;

let saveTimer: ReturnType<typeof setTimeout> | null = null;
let unsaved = false;
// avoid a toast per keystroke while the disk is unhappy: one per failure streak
let saveFailing = false;

/** Schedule a save of the notes state. */
export function persist(): void {
  unsaved = true;
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => void flushState(), SAVE_DELAY_MS);
}

/**
 * Take over a state another tab just saved. Its copy is on disk and newer
 * than ours; a pending save of this tab's stale copy would overwrite it.
 */
export function adoptState(next: AppState): void {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = null;
  unsaved = false;
  store.state = next;
  clearUndo(); // placements from the old copy
}

// the save on its way to the backend. Saves never overlap: two invokes in
// flight may reach the disk in either order, and the older one could win.
let saving: Promise<void> | null = null;

/**
 * Save pending changes now. Safe to call at any time. Resolves once every
 * change made before the call is on disk (or the save failed): it first
 * waits for a save already in flight, so a flush on quit or hide never
 * reports done while an earlier write is still pending.
 */
export async function flushState(): Promise<void> {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = null;
  // re-check after each wait: another caller may have started a newer save
  while (saving) await saving;
  if (!unsaved) return;
  saving = writeState();
  try {
    await saving;
  } finally {
    saving = null;
  }
}

async function writeState(): Promise<void> {
  unsaved = false;
  let ok = false;
  try {
    ok = await platform.saveState(JSON.stringify(store.state));
  } catch (err) {
    console.error("[oxide] saveState failed", err);
  }
  if (ok) {
    saveFailing = false;
    return;
  }
  // keep the changes marked dirty so the next flush tries again
  unsaved = true;
  if (!saveFailing) toast("保存笔记失败");
  saveFailing = true;
}

// ---------------------------------------------------------------------------
// Settings persistence
// ---------------------------------------------------------------------------

// which shortcuts failed on the last save — re-announced only when it changes
let lastShortcutFailures = "";

/** Change one or more settings, then apply and save them. */
export function updateSettings(change: (settings: OxideSettings) => void): void {
  change(store.settings);
  void saveSettings();
}

// One settings save at a time (like the notes above); changes made while one
// is in flight are sent together right after it.
let settingsSaving: Promise<void> | null = null;
let settingsDirty = false;

/** Apply and save the current settings (they are small — no debounce). */
export async function saveSettings(): Promise<void> {
  setSoundsEnabled(store.settings.sounds);
  settingsDirty = true;
  while (settingsSaving) await settingsSaving;
  if (!settingsDirty) return; // a save that started after this change carried it
  settingsDirty = false;
  settingsSaving = sendSettings();
  try {
    await settingsSaving;
  } finally {
    settingsSaving = null;
  }
}

async function sendSettings(): Promise<void> {
  try {
    const res = await platform.saveSettings(store.settings);
    const failures = [
      res.togglePanelOk ? "" : "toggle",
      res.captureClipboardOk ? "" : "capture",
      res.snapWindowOk ? "" : "snap",
    ].join("|");
    if (failures !== "||" && failures !== lastShortcutFailures) {
      toast("有快捷键注册失败");
    }
    lastShortcutFailures = failures;
  } catch (err) {
    console.error("[oxide] saveSettings failed", err);
    toast("保存设置失败");
  }
}

// ---------------------------------------------------------------------------
// Undo stack (see notes.ts: snapshotPlacements / restorePlacements)
// ---------------------------------------------------------------------------

const UNDO_LIMIT = 20;
const undoStack: Placement[][] = [];

export function pushUndo(placements: Placement[]): void {
  if (placements.length === 0) return;
  undoStack.push(placements);
  if (undoStack.length > UNDO_LIMIT) undoStack.shift();
}

export function popUndo(): Placement[] | undefined {
  return undoStack.pop();
}

export function canUndo(): boolean {
  return undoStack.length > 0;
}

export function clearUndo(): void {
  undoStack.length = 0;
}
