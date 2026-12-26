// The desktop bridge: OxideDesktopApi on top of Tauri's IPC. The commands
// and events live in src-tauri/src/commands.rs and lib.rs; their names are
// pinned in src/shared/ipc.ts.
//
// Only loaded behaviour-wise inside the desktop app (isTauri()); the plain
// website never calls into it.

import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  CMD,
  EVT,
  type AppInfo,
  type CapturePayload,
  type DesktopEvent,
  type DisplayInfo,
  type OxideDesktopApi,
  type ResizeDirection,
  type SaveSettingsResult,
  type UpdateCheck,
  type UpdateProgress,
} from "../shared/ipc";
import type { OxideSettings } from "../shared/types";

/** One-way call: errors are logged, never thrown at the caller. */
function send(cmd: string, args?: Record<string, unknown>): void {
  invoke(cmd, args).catch((err: unknown) => console.error(`[oxide] ${cmd} failed`, err));
}

// Window-motion commands run one after another. Tauri runs async commands
// concurrently, so a quick click's "drag end" could reach the backend before
// its "drag start" and leave the window glued to the cursor; chaining each
// invoke on the previous one's completion keeps them in order.
export function orderedSender(
  call: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>
): (cmd: string, args?: Record<string, unknown>) => void {
  let queue: Promise<unknown> = Promise.resolve();
  return (cmd, args) => {
    // a failed command is logged and never blocks the ones behind it
    queue = queue
      .then(() => call(cmd, args))
      .catch((err: unknown) => console.error(`[oxide] ${cmd} failed`, err));
  };
}
const sendInOrder = orderedSender((cmd, args) => invoke(cmd, args));

function subscribe<T>(event: string, cb: (payload: T) => void): void {
  listen<T>(event, (e) => cb(e.payload)).catch((err: unknown) =>
    console.error(`[oxide] listen ${event} failed`, err)
  );
}

function createDesktopApi(): OxideDesktopApi {
  return {
    loadState: () => invoke<string | null>(CMD.loadState),
    saveState: (json) => invoke<boolean>(CMD.saveState, { json }),
    copyText: (text) => invoke<boolean>(CMD.copyText, { text }),
    loadSettings: () => invoke<OxideSettings>(CMD.loadSettings),
    saveSettings: (settings) => invoke<SaveSettingsResult>(CMD.saveSettings, { settings }),
    exportNotes: (json) => invoke<boolean>(CMD.exportNotes, { json }),
    importNotes: () => invoke<string | null>(CMD.importNotes),
    listDisplays: () => invoke<DisplayInfo[]>(CMD.listDisplays),
    appInfo: () => invoke<AppInfo>(CMD.appInfo),
    checkUpdate: (current) => invoke<UpdateCheck>(CMD.checkUpdate, { current }),
    applyUpdate: () => invoke<void>(CMD.applyUpdate),
    hideWindow: () => send(CMD.hideWindow),
    quitApp: () => send(CMD.quitApp),
    flushDone: () => send(CMD.flushDone),
    openExternal: (url) => send(CMD.openExternal, { url }),
    openDataDir: () => send(CMD.openDataDir),
    pillShrink: (width, height) => sendInOrder(CMD.pillShrink, { width, height }),
    pillRestore: () => sendInOrder(CMD.pillRestore),
    quickEnter: (width, height) => sendInOrder(CMD.quickEnter, { width, height }),
    quickExit: () => sendInOrder(CMD.quickExit),
    windowDragStart: () => sendInOrder(CMD.windowDragStart),
    windowDragEnd: () => sendInOrder(CMD.windowDragEnd),
    windowResizeStart: (direction: ResizeDirection) =>
      sendInOrder(CMD.windowResizeStart, { direction }),
    windowResizeEnd: () => sendInOrder(CMD.windowResizeEnd),
    fitMenu: (width, height) => invoke<void>(CMD.fitMenu, { width, height }),
    restoreMenu: () => send(CMD.restoreMenu),
    debug: (text) => send(CMD.debugLog, { text }),
    onCapture: (cb) => subscribe<CapturePayload>(EVT.capture, cb),
    onUpdateProgress: (cb) => subscribe<UpdateProgress>(EVT.updateProgress, cb),
    on: (event: DesktopEvent, cb) => subscribe<unknown>(EVT[event], () => cb()),
  };
}

/** The desktop API, or null when running as a plain website. */
export const desktopApi: OxideDesktopApi | null = isTauri() ? createDesktopApi() : null;
