// Desktop IPC contract between the Tauri backend (src-tauri/src/commands.rs)
// and the view (src/mainview/desktop.ts).
//
// Command and event names must match on both sides, and both ship together,
// so the contract can change freely — only the files on disk (settings.json,
// notes.json) have to stay compatible across versions.
//
// Pure data + types only.

import type { OxideSettings } from "./types";

/** Backend commands (view -> backend, awaited with invoke()). */
export const CMD = {
  loadState: "load_state",
  saveState: "save_state",
  copyText: "copy_text",
  loadSettings: "load_settings",
  saveSettings: "save_settings",
  exportNotes: "export_notes",
  importNotes: "import_notes",
  listDisplays: "list_displays",
  appInfo: "app_info",
  hideWindow: "hide_window",
  quitApp: "quit_app",
  flushDone: "flush_done",
  openExternal: "open_external",
  openDataDir: "open_data_dir",
  pillShrink: "pill_shrink",
  pillRestore: "pill_restore",
  quickEnter: "quick_enter",
  quickExit: "quick_exit",
  windowDragStart: "window_drag_start",
  windowDragEnd: "window_drag_end",
  windowResizeStart: "window_resize_start",
  windowResizeEnd: "window_resize_end",
  fitMenu: "fit_menu",
  restoreMenu: "restore_menu",
  debugLog: "debug_log",
  checkUpdate: "check_update",
  applyUpdate: "apply_update",
} as const;

/** Backend events (backend -> view). */
export const EVT = {
  /** Clipboard text captured by a global shortcut or the double-tap hook. */
  capture: "oxide://capture",
  /** About to quit: save now, then call flushDone. */
  flush: "oxide://flush",
  /** The panel was shown (shortcut, tray, second launch). */
  shown: "oxide://shown",
  /** The panel is about to hide. */
  hiding: "oxide://hiding",
  /** Tray → Settings… */
  openSettings: "oxide://open-settings",
  /** Tray → New note… */
  newNote: "oxide://new-note",
  /** In-app update download progress. */
  updateProgress: "oxide://update-progress",
} as const;

/** Result of Settings → About → check for updates. */
export interface UpdateCheck {
  status: "upToDate" | "available" | "error";
  current: string;
  latest: string | null;
  /** Windows desktop can silent-install; otherwise open releaseUrl. */
  canInstall: boolean;
  releaseUrl: string | null;
  message: string | null;
}

export interface UpdateProgress {
  received: number;
  total: number;
}

/** Which global shortcuts registered after a settings save. */
export interface SaveSettingsResult {
  togglePanelOk: boolean;
  captureClipboardOk: boolean;
  snapWindowOk: boolean;
}

/** Connected display, for the snap-shortcut monitor picker. */
export interface DisplayInfo {
  id: number;
  label: string;
  primary: boolean;
  internal: boolean;
}

/** Fired when the global capture shortcut grabs clipboard text. */
export interface CapturePayload {
  text: string;
}

export type DesktopOs = "windows" | "macos" | "linux";

/** Which edge or corner starts a window resize (frameless panel). */
export type ResizeDirection = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";

export interface AppInfo {
  /** Where notes and settings live, shortened for display (e.g. %LOCALAPPDATA%\oxidized). */
  dataDir: string;
  os: DesktopOs | string;
  /** Whether double-tap capture works on this platform (Windows). */
  doubleTap: boolean;
}

/** Events the view can subscribe to on desktop. */
export type DesktopEvent = "flush" | "shown" | "hiding" | "openSettings" | "newNote";

/** The desktop API the view talks to (src/mainview/desktop.ts implements it). */
export interface OxideDesktopApi {
  // requests
  /** The saved notes as JSON, or null on a fresh install. */
  loadState(): Promise<string | null>;
  saveState(json: string): Promise<boolean>;
  copyText(text: string): Promise<boolean>;
  loadSettings(): Promise<OxideSettings>;
  saveSettings(settings: OxideSettings): Promise<SaveSettingsResult>;
  exportNotes(json: string): Promise<boolean>;
  importNotes(): Promise<string | null>;
  listDisplays(): Promise<DisplayInfo[]>;
  appInfo(): Promise<AppInfo>;
  checkUpdate(current: string): Promise<UpdateCheck>;
  /** Re-resolve latest setup, silent-install, then quit (Windows). */
  applyUpdate(): Promise<void>;
  // fire-and-forget
  hideWindow(): void;
  quitApp(): void;
  flushDone(): void;
  openExternal(url: string): void;
  openDataDir(): void;
  // logical CSS px — never multiply by devicePixelRatio
  pillShrink(width: number, height: number): void;
  pillRestore(): void;
  /** Quick-entry strip: fixed size, position still remembered. */
  quickEnter(width: number, height: number): void;
  quickExit(): void;
  windowDragStart(): void;
  windowDragEnd(): void;
  windowResizeStart(direction: ResizeDirection): void;
  windowResizeEnd(): void;
  /** Temporarily grow the window so a context menu fits (logical CSS px). */
  fitMenu(width: number, height: number): Promise<void>;
  restoreMenu(): void;
  debug(text: string): void;
  onCapture(cb: (payload: CapturePayload) => void): void;
  onUpdateProgress(cb: (payload: UpdateProgress) => void): void;
  on(event: DesktopEvent, cb: () => void): void;
}
