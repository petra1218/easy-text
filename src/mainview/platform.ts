// Platform adapter: the Tauri desktop bridge (desktop.ts) in the app,
// localStorage in the browser. Everything the view needs from "outside"
// goes through this one interface.

import type {
  AppInfo,
  CapturePayload,
  DesktopEvent,
  DisplayInfo,
  OxideDesktopApi,
  ResizeDirection,
  SaveSettingsResult,
  UpdateCheck,
  UpdateProgress,
} from "../shared/ipc";
import type { OxideSettings } from "../shared/types";
import { isNewerVersion } from "./version";
import { desktopApi } from "./desktop";

const LS_KEY = "oxide-state-v1";
const SETTINGS_LS_KEY = "oxide-settings-v1";

export interface Platform {
  readonly isDesktop: boolean;
  /** The saved notes as JSON, or null when there are none yet. */
  loadState(): Promise<string | null>;
  saveState(json: string): Promise<boolean>;
  /** Keep a state blob we couldn't parse, so overwriting it loses nothing. */
  stashUnreadableState(raw: string): void;
  /** The stored settings, unvalidated — run them through mergeSettings(). */
  loadSettings(): Promise<unknown>;
  saveSettings(settings: OxideSettings): Promise<SaveSettingsResult>;
  copy(text: string): Promise<boolean>;
  exportNotes(json: string): Promise<boolean>;
  importNotes(): Promise<string | null>;
  listDisplays(): Promise<DisplayInfo[]>;
  /** Where the data lives and what the desktop can do; null in the browser. */
  appInfo(): Promise<AppInfo | null>;
  checkUpdate(current: string): Promise<UpdateCheck>;
  /** Windows desktop: re-resolve setup.exe, silent-install, quit. */
  applyUpdate(): Promise<void>;
  onUpdateProgress(cb: (payload: UpdateProgress) => void): void;
  hide(): void;
  quit(): void;
  /** Answer to the backend's "flush" event: pending edits are saved. */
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
  fitMenu(width: number, height: number): Promise<void>;
  restoreMenu(): void;
  debug(text: string): void;
  onCapture(cb: (payload: CapturePayload) => void): void;
  /** Another copy of the app saved the notes (browser: another tab). */
  onExternalState(cb: (json: string) => void): void;
  on(event: DesktopEvent, cb: () => void): void;
}

function desktopPlatform(oxide: OxideDesktopApi): Platform {
  return {
    isDesktop: true,
    loadState: () => oxide.loadState(),
    saveState: (json) => oxide.saveState(json),
    stashUnreadableState() {}, // the main process quarantines the file itself
    loadSettings: () => oxide.loadSettings(),
    saveSettings: (settings) => oxide.saveSettings(settings),
    copy: (text) => oxide.copyText(text),
    exportNotes: (json) => oxide.exportNotes(json),
    importNotes: () => oxide.importNotes(),
    listDisplays: () => oxide.listDisplays(),
    appInfo: () => oxide.appInfo(),
    checkUpdate: (current) => oxide.checkUpdate(current),
    applyUpdate: () => oxide.applyUpdate(),
    onUpdateProgress: (cb) => oxide.onUpdateProgress(cb),
    hide: () => oxide.hideWindow(),
    quit: () => oxide.quitApp(),
    flushDone: () => oxide.flushDone(),
    openExternal: (url) => oxide.openExternal(url),
    openDataDir: () => oxide.openDataDir(),
    pillShrink: (width, height) => oxide.pillShrink(width, height),
    pillRestore: () => oxide.pillRestore(),
    quickEnter: (width, height) => oxide.quickEnter(width, height),
    quickExit: () => oxide.quickExit(),
    windowDragStart: () => oxide.windowDragStart(),
    windowDragEnd: () => oxide.windowDragEnd(),
    windowResizeStart: (direction) => oxide.windowResizeStart(direction),
    windowResizeEnd: () => oxide.windowResizeEnd(),
    fitMenu: (width, height) => oxide.fitMenu(width, height),
    restoreMenu: () => oxide.restoreMenu(),
    debug: (text) => oxide.debug(text),
    onCapture: (cb) => oxide.onCapture(cb),
    onExternalState() {}, // one window, one writer
    on: (event, cb) => oxide.on(event, cb),
  };
}

function readStorage(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null; // storage disabled (private mode, blocked cookies)
  }
}

function writeStorage(key: string, value: string): boolean {
  try {
    localStorage.setItem(key, value);
    return true;
  } catch (err) {
    console.error("[oxide] localStorage write failed", err);
    return false;
  }
}

function copyWithExecCommand(text: string): boolean {
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.style.position = "fixed";
  ta.style.opacity = "0";
  document.body.appendChild(ta);
  ta.select();
  try {
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    ta.remove();
  }
}

const GITCODE_RELEASES = "https://gitcode.com/petra1218/easy-text/releases";
const GITHUB_LATEST_API = "https://api.github.com/repos/petra1218/easy-text/releases/latest";
const GITCODE_LATEST_API = "https://api.gitcode.com/api/v5/repos/petra1218/easy-text/releases/latest";
const GITCODE_LATEST_ALT = "https://gitcode.com/api/v5/repos/petra1218/easy-text/releases/latest";

async function browserFetchLatest(): Promise<{ tag: string; releaseUrl: string }> {
  const tryUrl = async (url: string, headers?: HeadersInit) => {
    const res = await fetch(url, { headers });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return (await res.json()) as { tag_name?: string; html_url?: string };
  };
  let release;
  try {
    release = await tryUrl(GITCODE_LATEST_API);
  } catch {
    try {
      release = await tryUrl(GITCODE_LATEST_ALT);
    } catch {
      release = await tryUrl(GITHUB_LATEST_API, { Accept: "application/vnd.github+json" });
    }
  }
  return {
    tag: release.tag_name ?? "",
    releaseUrl: release.html_url || GITCODE_RELEASES,
  };
}

function browserPlatform(): Platform {
  return {
    isDesktop: false,
    async loadState() {
      return readStorage(LS_KEY);
    },
    async saveState(json) {
      return writeStorage(LS_KEY, json);
    },
    stashUnreadableState(raw) {
      writeStorage(`${LS_KEY}.unreadable`, raw);
    },
    async loadSettings() {
      const raw = readStorage(SETTINGS_LS_KEY);
      return raw ? JSON.parse(raw) : null;
    },
    async saveSettings(settings) {
      if (!writeStorage(SETTINGS_LS_KEY, JSON.stringify(settings))) {
        throw new Error("settings could not be stored");
      }
      return { togglePanelOk: true, captureClipboardOk: true, snapWindowOk: true };
    },
    async copy(text) {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch {
        // fallback for non-secure contexts
        return copyWithExecCommand(text);
      }
    },
    async exportNotes(json) {
      const stamp = new Date().toISOString().slice(0, 10);
      const url = URL.createObjectURL(new Blob([json], { type: "application/json" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = `etext-notes-${stamp}.json`;
      a.click();
      // revoking right away can cancel the download in some browsers
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      return true;
    },
    importNotes() {
      return new Promise<string | null>((resolve) => {
        const input = document.createElement("input");
        input.type = "file";
        input.accept = "application/json,.json";
        input.addEventListener("change", () => {
          const file = input.files?.[0];
          if (!file) return resolve(null);
          file.text().then(resolve, () => resolve(null));
        });
        input.addEventListener("cancel", () => resolve(null));
        input.click();
      });
    },
    async listDisplays() {
      return [];
    },
    async appInfo() {
      return null;
    },
    async checkUpdate(current) {
      try {
        const { tag, releaseUrl } = await browserFetchLatest();
        if (!isNewerVersion(tag, current)) {
          return {
            status: "upToDate",
            current,
            latest: tag.replace(/^v/i, "") || null,
            releaseUrl,
            canInstall: false,
            message: null,
          };
        }
        return {
          status: "available",
          current,
          latest: tag.replace(/^v/i, "") || tag,
          releaseUrl,
          canInstall: false,
          message: null,
        };
      } catch (err) {
        console.error("[oxide] update check failed", err);
        return {
          status: "error",
          current,
          latest: null,
          releaseUrl: GITCODE_RELEASES,
          canInstall: false,
          message: String(err),
        };
      }
    },
    async applyUpdate() {
      window.open(GITCODE_RELEASES, "_blank", "noopener");
    },
    onUpdateProgress() {},
    hide() {},
    quit() {},
    flushDone() {},
    openExternal(url) {
      window.open(url, "_blank", "noopener");
    },
    openDataDir() {},
    pillShrink() {},
    pillRestore() {},
    quickEnter() {},
    quickExit() {},
    windowDragStart() {},
    windowDragEnd() {},
    windowResizeStart(_direction) {},
    windowResizeEnd() {},
    async fitMenu() {},
    restoreMenu() {},
    debug(text) {
      console.log("[oxide]", text);
    },
    onCapture() {},
    onExternalState(cb) {
      // fires in every other tab of this origin when one of them saves
      window.addEventListener("storage", (e) => {
        if (e.key === LS_KEY && e.newValue) cb(e.newValue);
      });
    },
    on() {},
  };
}

export const platform: Platform = desktopApi ? desktopPlatform(desktopApi) : browserPlatform();
export const isDesktop = platform.isDesktop;
