# AGENTS.md

EText — 悬浮、键盘优先的便签（中文汉化改造版）。 One UI codebase runs as a Tauri 2 desktop app (Rust backend, system webview) and as a plain website. Bun + TypeScript (strict), vanilla TS/CSS, **no frontend framework**.

## Commands

```sh
bun install                 # install (CI pins bun 1.3.14 + --frozen-lockfile)
bun run dev                 # tauri dev: starts serve.ts (devUrl :4820), builds src-tauri, launches the app
bun run web                 # browser mode at http://localhost:4820 (serve.ts)
bun run build:web           # renderer → dist-renderer/ (Tauri's frontendDist)
bun run build               # tauri build → src-tauri/target/release/bundle/
bunx tsc --noEmit           # typecheck (CI gate)
bun test                    # TS unit tests in tests/ (CI gate)
bun run test:rust           # cargo test for src-tauri (CI gate)
bun run e2e                 # Playwright against the browser build (CI gate)
bun run e2e:desktop         # WebDriver against target/debug/etext via tauri-driver (Linux, X11; CI gate)
```

There is **no linter or formatter**. Linux builds need `libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev libxdo-dev` (see `.github/workflows/ci.yml`; the desktop e2e job also needs `webkit2gtk-driver xvfb xdotool xclip`, and `cargo install tauri-driver --locked`). CI also runs `bun run build` on macOS, Windows, and Linux.

Unit tests cover pure logic only: TS in `src/shared`, `src/mainview/notes.ts`, `markdown.ts`, `accelerator.ts`, `version.ts`; Rust `#[cfg(test)]` modules in `storage.rs`, `settings.rs`, `motion.rs`, `panel.rs` (`fit_into`, `needs_rescue`), `shortcuts.rs`, `doubletap.rs` (`TapDetector`), `debounce.rs`. Keep new logic in modules like those so it stays testable. UI behavior goes in `e2e/app.e2e.ts`; anything that needs the real window/IPC/disk goes in `e2e/desktop/run.ts`.

## Architecture

Backend (`src-tauri/src/`, Rust):

- `lib.rs` — wiring only: `AppCtx` (paths, settings, state, panel, shortcuts, quit flag), clipboard capture, tray menu, `apply_settings`, quit/flush protocol, `run()`.
- `panel.rs` — the one webview window (label `panel`): create/show/hide/toggle, pill frame, snap, placement + off-screen recovery, frame persistence (debounced), display list.
- `motion.rs` — window drag / momentum glide / resize / slide state machine in physical px with injected time (no Tauri imports; driven through `MotionTarget`). An 8 ms ticker thread in `panel.rs` steps it.
- `storage.rs` — data paths, atomic writes, `StateFile` (notes: backup, quarantine, legacy migration) and `SettingsStore`.
- `settings.rs` — `Settings` (serde camelCase) + `merge_settings()`; the Rust twin of `src/shared/settings.ts`.
- `shortcuts.rs` — global shortcuts (tauri-plugin-global-shortcut) + accelerator normalization + double-tap lifecycle.
- `doubletap.rs` — `TapDetector` and the Windows `WH_KEYBOARD_LL` hook (own thread, `SendInput` Ctrl+C, clipboard sequence check). Stub elsewhere (`SUPPORTED = cfg!(windows)`).
- `commands.rs` — every `#[tauri::command]` the view invokes, with payload validation.
- `debounce.rs` — trailing-edge `Debouncer` (one waiter thread); saves the window frame after Moved/Resized bursts.

View (`src/mainview/`, runs in Tauri and in a plain browser):

- `index.ts` — entry point only; holds `APP_VERSION` (see Gotchas) and calls `boot()` in `app.ts`.
- `desktop.ts` — the Tauri bridge (`invoke`/`listen` → `OxideDesktopApi`), `null` outside Tauri. Window-motion commands go through `orderedSender` so they reach the backend in order. `platform.ts` — the desktop/browser seam (`isDesktop`); browser mode uses `localStorage` keys `oxide-state-v1` / `oxide-settings-v1`.
- `store.ts` — persisted state + settings, saving, undo. `ui.ts` — transient UI state (selection, view, drafts).
- `notes.ts` — **pure** operations on the notes state. `actions.ts` — user commands: call `notes.ts`, `persist()`, `invalidate()`.
- `render.ts` — microtask render scheduler: `invalidate("list" | "settings")`, `afterRender()`. Never call a view's render function directly.
- `shell.ts` — the persistent `.panel`, view switching, pill face. `views/list.ts` — the note list (rebuilt from state each render, events delegated). `views/settings/` — one file per Settings tab (`general`, `shortcuts`, `data`, `about`); `views/controls.ts` — the shared row widgets.
- `menus.ts` (note / section / app menus) on top of `menu.ts`; `keyboard.ts`, `cheatsheet.ts` (`?` overlay), `confirm.ts` (in-panel confirm dialog — never `window.confirm()`, which the macOS webview doesn't implement), `toast.ts` (optional action button, e.g. Undo), `selection.ts`, `pill.ts`, `grab.ts`, `resize.ts`, `theme.ts`, `markdown.ts`, `accelerator.ts`, `version.ts`.

Shared (`src/shared/`, imported by the view and tests):

- `types.ts` — state/settings types + `DEFAULT_SETTINGS`. Must stay pure data (**no imports**).
- `settings.ts` — `mergeSettings()`. `state.ts` — `parseAppState()`, Archive/Trash helpers. `ipc.ts` — command names (`CMD`), event names (`EVT`), `OxideDesktopApi`.

Elsewhere:

- `serve.ts` — browser dev server and Tauri's `devUrl`; bundles `src/mainview/index.ts` on the fly with `Bun.build`. `scripts/build-web.ts` — production bundle → `dist-renderer/`.
- `site/` — static marketing page (`bun run site` → localhost:5173, app at `/app/`). Deployed to GitHub Pages by `.github/workflows/site.yml`, with the browser build copied to `/app/`.
- `src-tauri/tauri.conf.json` — identifier, CSP, bundle targets, icons (`src-tauri/icons/`, generated from `assets/icon.png` with `bunx tauri icon`). `capabilities/default.json` grants only `core:default`; all app IPC goes through our own commands.
- `DESIGN.md` — the visual language spec; its appendix maps CSS classes to `src/mainview/style.css`. Keep style changes consistent with it.

## Storage

- Desktop: `%LOCALAPPDATA%\oxidized\settings.json`, `blobs/notes.json` (non-Windows: `~/.local/share/oxidized`). One-time migration from legacy `%APPDATA%\OxideNotes\notes.json`. `OXIDE_DATA_DIR=<dir>` overrides the location — **use it for any manual or automated run that shouldn't touch real notes**.
- Writes are atomic (temp file + fsync + rename) and sequence-numbered so a stale save never overwrites a newer one. `blobs/notes.json.bak` is the notes as they were at the last launch; an unreadable `notes.json` is copied to `notes.corrupt-<time>.json` before anything overwrites it, and the load falls back to the backup.
- State is a single JSON blob; the view debounces saves 350 ms (`persist()`), flushes on blur/hide/quit, then `save_state`.
- The notes file format is unchanged and must stay backward compatible: Archive and Trash are ordinary sections recognized by title (`isArchive` / `isTrash` in `shared/state.ts`).
- **Every new setting needs**: a default in `DEFAULT_SETTINGS` + a line in `mergeSettings()` (TS), a field + default + merge line in `settings.rs`, and an update to `tests/fixtures/default-settings.json` — both test suites check the defaults against that fixture. Missing any of these drops the setting. The window frame in settings is owned by the backend.

## Gotchas

- **Threading rule**: Tauri window getters (position, size, monitors) block on the main thread, and the motion ticker holds the motion lock while calling them. So every command is `async` (runs off the main thread), and main-thread callbacks (tray, shortcuts, window events, page load) hand panel work to `panel::off_main()`. Calling panel methods directly on the main thread can deadlock.
- **Quit flushes first**: `request_quit` emits `oxide://flush`, the view saves and calls `flush_done`, the backend waits up to 2.5 s, then exits. `ExitRequested` is prevented unless already quitting (closing the window hides it to the tray).
- **Window dragging is backend-driven**: the view only signals drag start/end (`grab.ts`); `motion.rs` tracks the global cursor, moves the window, then glides with momentum. Without a global cursor (Wayland) it falls back to `start_dragging()`. Resize prefers the native `start_resize_dragging` and falls back to cursor tracking (macOS). Don't reintroduce CSS `-webkit-app-region` or `data-tauri-drag-region` — they suppress clicks. The `electrobun-webkit-app-region-drag/no-drag` class names remain in the DOM as inert JS markers (`DRAG_CLASS` / `NO_DRAG_CLASS` in `dom.ts`).
- **Units**: `motion.rs` works in physical px; the saved window frame is logical and converted per monitor on restore. Don't multiply IPC sizes by `devicePixelRatio`.
- The pill frame snapshot (`panel.rs`) must not stack, and the pill-sized frame is never saved as the window size. The window is non-resizable with no min size while in pill mode.
- Global shortcut accelerators are normalized for the parser (`Plus`→`Equal`, `Return`→`Enter`, `Esc`→`Escape`); an invalid one is reported per shortcut and never disables the others.
- `src-tauri/` changes recompile under `bun run dev` (tauri watches it); view code hot-reloads through `serve.ts`. `platform.debug()` routes view logs to the backend's stderr as `[oxide:view]`.
- `single-instance` and launch-at-login are enabled in release builds only, so a dev run doesn't fight an installed copy.
- The release workflow requires the version in **exactly two places, in sync**, each matching a single regex: `package.json` and the `APP_VERSION` const at the start of a line in `src/mainview/index.ts`. `tauri.conf.json` reads `../package.json`; `Cargo.toml` deliberately has no version. Adding another `version:` line or `APP_VERSION` const breaks releases. Releases are manual GitHub Actions only (`workflow_dispatch`, X.Y.Z newer than current, from `main`) — never tag or bump version locally.
- Keep `bun.lock` and `src-tauri/Cargo.lock` committed and current — CI installs with `--frozen-lockfile`.
- Windows double-tap capture briefly simulates `Ctrl+C`, replacing the clipboard; capturing from elevated windows fails without admin rights.
- No code-signing certs are configured; builds are unsigned.
- `TODO.md` exists as scratch but is gitignored/untracked; don't rely on it or commit it.
