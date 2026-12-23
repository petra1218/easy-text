# EText（中文汉化版）

> 本仓库为中文汉化版，产品名已改为 EText，界面文案已译为简体中文，代码逻辑与原版一致。运行时标识符（应用 ID、存储键、快捷键、隐藏分区名等）保持原样以确保数据与功能兼容。

Oxide is a small, floating scratchpad for the ideas, snippets, and prompts you pick up while working. It stays out of the way until you need it, then lets you capture text, organize it, and keep moving without breaking your flow.

Everything stays local. There are no accounts, sync services, or telemetry.

## Changelog

### 1.3.0

- **Rebuilt in Rust** — The desktop app now runs on Tauri 2 with a Rust backend instead of Electron. Installers are a few MB instead of ~100 MB (the Linux AppImage is larger because it bundles WebKitGTK), it starts faster, and it uses the system webview. Notes and settings files stay where they are and in the same format.
- **Native double-tap capture** — On Windows, the double-tap hook is now built into the app rather than a hidden PowerShell helper.
- **Undo right in the toast** — Deleting or archiving notes shows an **Undo** button in the toast.
- **Keyboard cheat sheet** — Press `?` (or ⋯ → Keyboard shortcuts) for every panel shortcut at a glance.
- **Paste a list, get a list** — In the composer, `Ctrl+Shift+Enter` adds one note per line, with bullets and numbering stripped.
- **Jump between sections** — `Ctrl+1` … `Ctrl+9` jumps to a section and selects its first note.
- **Esc hides the panel** — Optional, in Settings → General.
- **Tray actions** — The tray menu can open a new note, capture the clipboard, or open Settings directly.
- **Check for updates** — Settings → About can check GitHub for a newer release (only when you click it).
- **Menus work from the keyboard** — Arrow keys move through a right-click menu and Enter picks; keys no longer leak through an open menu to the notes behind it.
- **Asks before it can't undo** — Emptying the Trash and importing a backup confirm first, in the panel.
- **Big lists stay quick** — With thousands of notes, searching, moving the selection and redrawing the list are many times faster.
- **Safer saving** — Saves never overlap, quitting waits for the last one, a note you're still editing is saved when the panel hides or quits, a missing notes file is restored from the launch backup, and an unreadable settings file is kept aside instead of overwritten.
- **Fixes** — The window reopens where you left it; import works on macOS; Undo no longer reverts edits made after restoring a note by hand; double-click to edit works on Windows; typing with an input method (Chinese, Japanese, …) no longer adds half-finished notes; menus and toasts stay inside the panel; two open browser tabs no longer overwrite each other; `Ctrl+,` opens Settings even while typing; no theme flash on launch; browser accelerators like reload and print no longer fire inside the desktop app.
- **Tests** — End-to-end tests for both the browser build (Playwright) and the real desktop app (WebDriver via tauri-driver), plus Rust unit tests for storage, settings, motion, and capture.

### 1.2.0

- **Tabbed Settings** — Settings is split into General, Shortcuts, Data, and About instead of one long page. The separate About screen is gone.
- **Shorter ⋯ menu** — Appearance and Always on top now live only in Settings. New **Archive & Trash…** entry jumps straight to archived and deleted notes; "Collapse all" turns into "Expand all" when everything is collapsed.
- **Clear a shortcut** — While recording a global shortcut, press Backspace to unset it.
- **Safer storage** — Notes are written atomically, the last launch is kept as `blobs/notes.json.bak`, and an unreadable notes file is preserved instead of being overwritten. Edits made right before hiding or quitting are no longer lost.
- **Fixes** — One invalid shortcut no longer disables all global shortcuts; "Clear completed" leaves the Archive alone; closing the panel hides it to the tray; only one copy of the installed app runs at a time; the window opens at exactly 380×680 on scaled displays.
- **Under the hood** — The app was restructured into small modules with unit tests. Notes and settings files stay compatible.

### 1.1.1

- **No source-window screenshots** — Capturing a note no longer takes a screenshot of the window the text came from. The setting, preview chip, and `blobs/shots/` folder are gone. Leftover shot files are deleted the next time the desktop app starts.

### 1.1.0

- **Electron desktop app** — Oxide now runs on Electron instead of Electrobun, with installers from electron-builder (Windows NSIS/zip, macOS dmg/zip, Linux AppImage/deb). Notes and settings files stay compatible.
- **Manual resize only** — Drag the bottom-right corner grip to resize. Opening or closing the ⋯ menu no longer changes the window size.
- **Default size on launch** — Every start opens at 380×680 (shrunk to fit a small screen). Last position is still restored.
- **Snap display** — Settings → Snap display picks which monitor the snap hotkey (`Ctrl+Shift+M`) uses: primary, current, or a specific screen.

### 1.0.2

- Maintenance release of the Electrobun desktop app.

### 1.0.1

- First public release (Electrobun desktop app and browser mode).

## Features

- **Capture text from anywhere** - Select text in another app and double-tap the configured capture key, or use the clipboard shortcut.
- **Stage prompts and ideas** - Keep follow-up prompts in a queue while an AI tool or another task is still running.
- **Floating workspace** - Keep Oxide above other windows, minimize it to a small pill, or snap it to a screen edge or corner on a chosen monitor.
- **Organize with sections** - Create, rename, collapse, color, and reorder sections. Choose a default section for new captures.
- **Drag and drop notes** - Reorder notes, move them between sections, and see a clear preview of where a dragged note will land.
- **Search and filter** - Search notes quickly or hide completed items when you want a cleaner view.
- **Work with batches** - Select notes to copy them as plain text, a numbered list, or Markdown. Merge, duplicate, mark important, archive, or delete them in batches.
- **Archive and Trash** - Restore archived or deleted notes, or permanently remove items when you are ready.
- **Markdown-lite notes** - Use bold, italics, inline code, and links inside note cards.
- **Personal settings** - Choose a light, dark, or system theme; configure sounds, shortcuts, capture behavior, and completion preferences.
- **Backup** - Export and import notes as JSON. Window position, hide-completed, and launch-at-login persist on the desktop app.
- **Tray** - The desktop app stays in the system tray so the panel can hide without quitting.

## Run it

```sh
bun install
```

Run the browser version:

```sh
bun run web
```

Then open `http://localhost:4820`. Browser mode stores notes and settings in `localStorage`.

Run the desktop version (Tauri: starts the web dev server for the view, builds the Rust backend, and launches the app):

```sh
bun run dev
```

This needs a Rust toolchain ([rustup](https://rustup.rs)). On Linux, also install the WebKitGTK build dependencies:

```sh
sudo apt-get install -y libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev libxdo-dev
```

Build installers (into `src-tauri/target/release/bundle/`: NSIS on Windows, dmg/app on macOS, AppImage/deb on Linux):

```sh
bun run build
```

Set `OXIDE_DATA_DIR=<dir>` to keep a dev or test run away from your real notes.

## Tests

```sh
bunx tsc --noEmit        # typecheck
bun test                 # TypeScript unit tests
bun run test:rust        # Rust unit tests
bun run e2e              # Playwright end-to-end tests against the browser build
bun run e2e:desktop      # WebDriver end-to-end tests against the desktop app (Linux; see below)
```

`e2e:desktop` drives a debug build through [`tauri-driver`](https://crates.io/crates/tauri-driver) and WebKitWebDriver. Build it with `bunx tauri build --debug --no-bundle`, install `tauri-driver` with `cargo install tauri-driver --locked`, and run under X11 (CI uses `xvfb-run` with `webkit2gtk-driver`, `xdotool`, and `xclip`).

## Platform support

| Platform | Status |
| --- | --- |
| macOS 14+ | Officially supported |
| Windows 11+ | Officially supported |
| Ubuntu 22.04+ | Officially supported |
| Windows 10 | Works and tested, but not officially supported |

Browser mode works independently of the desktop shell and can be used on other platforms.

## Releases

Releases are published from the GitHub Actions website. The workflow updates the application version, commits it to `main`, creates the release tag, builds macOS, Windows, and Ubuntu installers with Tauri, and publishes the GitHub release.

Before the first release, make sure the repository allows GitHub Actions to write repository contents and that branch protection allows the Actions bot to push the version commit to `main`.

To publish a version:

1. Push the changes to be released to `main`.
2. Open the repository's **Actions** tab.
3. Select the **Release** workflow.
4. Click **Run workflow**.
5. Select `main` and enter a version such as `0.2.0`.
6. Click **Run workflow** and wait for the build and publish jobs to finish.

The version must be a new `X.Y.Z` semantic version. The workflow also updates the version shown in Settings → About. No local tag or release command is needed.

## Marketing site

The page in `site/` is deployed to GitHub Pages by the **Site** workflow on every push to `main` that touches `site/` or the app's view code, and on manual **Run workflow**. The browser build of the app ships alongside it at `/app/`, so visitors can try Oxide without installing anything.

Live: [https://hologramsteve.github.io/oxidized/](https://hologramsteve.github.io/oxidized/)

Local preview:

```sh
bun run site
```

Then open `http://localhost:5173` (the browser app is at `/app/`). Drop screenshots in `site/shots/1.png` … `4.png` and commit them so they ship with the page.

## Shortcuts

Global shortcuts are configurable in Settings.

| Keys | Action |
| --- | --- |
| `Shift` `Shift` | Capture the current selection from another app |
| `Ctrl+Shift+C` | Capture the current clipboard text |
| `Ctrl+Shift+Space` | Show or hide the panel |
| `Ctrl+Shift+M` | Snap the panel to its configured position |

Panel shortcuts:

| Keys | Action |
| --- | --- |
| `Up` / `Down` | Navigate notes; hold `Shift` to extend selection |
| `Alt+Up` / `Alt+Down` | Move selected notes |
| `Space` | Mark selected notes done or not done |
| `Enter` | Edit the selected note |
| `Ctrl+C` | Copy selected notes |
| `Ctrl+Alt+C` | Copy selected notes as a numbered list |
| `Ctrl+A` | Select all visible notes |
| `Ctrl+D` | Duplicate selected notes |
| `Ctrl+I` | Mark selected notes important |
| `Ctrl+M` | Merge selected notes |
| `Ctrl+E` | Archive selected notes |
| `Delete` | Move selected notes to Trash |
| `Ctrl+Z` | Undo last delete or archive |
| `Ctrl+,` | Open Settings |
| `/` or `Ctrl+F` | Focus search |
| `Ctrl+1` … `Ctrl+9` | Jump to a section |
| `Ctrl+Shift+Enter` (composer) | Add one note per line |
| `?` | Show all keyboard shortcuts |
| `Esc` | Clear the selection (or hide the panel, if enabled in Settings) |
| Type with nothing selected | Focus the composer |

Right-click notes and sections for additional actions. Double-click a note to edit it and double-click a section title to rename it.

## Tech stack

- **Rust + Tauri 2** for the desktop shell: the window, tray, global shortcuts, clipboard, storage, and packaging. It uses the system webview (WebView2, WKWebView, WebKitGTK).
- **Bun** for package scripts, the dev server, and bundling the interface.
- **TypeScript** with strict type checking.
- **Vanilla TypeScript and CSS** for the interface. There is no frontend framework.
- **Win32 APIs** (a low-level keyboard hook) for double-tap capture on Windows.
- **Local storage** through JSON files on desktop and browser `localStorage` in web mode.
- **Playwright** and **WebDriver** (tauri-driver) for end-to-end tests.

## Project structure

```text
oxidized/
|-- assets/                    Icon sources
|-- e2e/
|   |-- app.e2e.ts             Playwright tests (browser build)
|   `-- desktop/run.ts         WebDriver tests (desktop app via tauri-driver)
|-- scripts/build-web.ts       Bundles the interface into dist-renderer/
|-- serve.ts                   Browser-mode development server (also the Tauri dev URL)
|-- site/                      Marketing page (GitHub Pages)
|-- src-tauri/                 Desktop app (Rust)
|   |-- tauri.conf.json        Window, bundle, and security config
|   `-- src/
|       |-- lib.rs             Wiring: app state, capture, tray, lifecycle
|       |-- panel.rs           The window: show/hide, pill frame, snap, placement
|       |-- motion.rs          Window drag, momentum glide, resize
|       |-- storage.rs         Data paths, atomic writes, notes + settings files
|       |-- settings.rs        Settings types and validation (mirrors src/shared/settings.ts)
|       |-- shortcuts.rs       Global shortcuts
|       |-- doubletap.rs       Double-tap capture (Windows keyboard hook)
|       `-- commands.rs        Commands the interface calls
`-- src/
    |-- mainview/              The interface (desktop window and website)
    |   |-- index.html         Window shell
    |   |-- index.ts           Entry point and app version
    |   |-- app.ts             Startup
    |   |-- desktop.ts         Tauri bridge (commands + events)
    |   |-- platform.ts        Desktop vs. browser storage and window calls
    |   |-- store.ts, ui.ts    Saved state and settings / transient UI state
    |   |-- notes.ts           Pure operations on notes and sections
    |   |-- actions.ts         User commands
    |   |-- shell.ts           Panel and view switching
    |   |-- views/             Note list, Settings tabs, shared row widgets
    |   |-- menus.ts, keyboard.ts, cheatsheet.ts, selection.ts, pill.ts, ...
    |   |-- style.css          Panel, cards, settings, and animations
    |   |-- sounds.ts          UI sounds
    |   `-- logo.ts            Embedded About logos
    `-- shared/
        |-- types.ts           Shared state types and defaults
        |-- settings.ts        Settings validation
        |-- state.ts           Notes-file validation, Archive/Trash helpers
        `-- ipc.ts             Desktop command/event names and OxideDesktopApi
tests/                         Unit tests (bun test)
```

## Local data

Desktop data is stored under `%LOCALAPPDATA%\oxidized` on Windows and `~/.local/share/oxidized` elsewhere:

```text
oxidized/
|-- settings.json
`-- blobs/
    |-- notes.json
    `-- notes.json.bak         The notes as they were at the last launch
```

If `notes.json` ever cannot be read, Oxide restores from the backup and keeps the unreadable file next to it as `notes.corrupt-<time>.json` instead of overwriting it.

Oxide does not upload or synchronize this data.

## Windows notes

- Double-tap capture is Windows-only for now. On macOS and Linux, use the clipboard shortcut.
- The double-tap capture helper briefly uses `Ctrl+C` to read the selected text. This can temporarily replace the clipboard contents.
- Capturing from elevated administrator windows may not work when Oxide is running without administrator privileges.
- Windows 10 has been tested and works, but it is outside the official support policy.
- Official desktop support covers macOS 14+, Windows 11+, and Ubuntu 22.04+.

## License

MIT License with the OpenAI/Anthropic Rider — see [LICENSE](LICENSE). Free for everyone except OpenAI, L.L.C. and Anthropic, PBC (and their affiliates); those parties and their derivatives are excluded from all rights, including use in AI training datasets.

## A note from the maker
A few notes about this project:
- **Code quality**: this project is partly vibe-coded, I know the code quality sucks. If you don't like it, buy shadcn's version or actually fix it.
- **This shit is copied from copper**: yeah that's the whole idea. see [this link](https://shadcn.com/copper) and [this link](https://x.com/deepseekailover/status/2083541502160945584)
- **I love you**: thanks, you're not alone