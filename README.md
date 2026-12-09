# <img src="public/app-icon.png" width="40" height="40" alt=""> Taskbud

Fast, keyboard-first hierarchical todo app for Windows (Go + React 19, on [mygo](https://github.com/egoist/mygo) and WebView2).
Capture a thought in a hotkey and work with it in **List**, **Board** (kanban) or **Timeline**
(Gantt) views — all projections of one tree.

> UI inspiration: Notion's calm inline-editing list and Asana's status circles,
> detail panel and board/timeline. Brand: emerald. The icon is the outliner itself —
> a task row with two rows nested under it — drawn in code by `scripts/make-icon.mjs`.

## Features (MVP)

- **Quick capture** — global hotkey `Alt+Q` from anywhere. Natural language:
  `Call the bank tomorrow !high`, `Submit report friday`, `Renew lease in 2 weeks`, `Pay taxes apr 15`.
- **Hierarchical list** — virtualized (thousands of rows), inline editing, Enter/Shift+Enter to add
  siblings/subtasks, Tab/Shift+Tab to indent/outdent, drag any row to reorder or nest — drag it
  right to indent under the row above, left to outdent.
- **Tree-aware completion** — a parent row shows its subtask progress; completing the last subtask
  completes the parent, and completing a parent completes its whole subtree. Fully completed task
  trees collect in a collapsible **Completed** section at the bottom of the List view; reopening any
  part of a tree keeps the rest beside it instead of splitting the family.
- **AI provider settings** — preconfigure OpenAI, Anthropic, Ollama, LM Studio or any
  OpenAI-compatible endpoint for upcoming AI features. Keys live in the OS keychain
  (Windows Credential Manager), never in the webview.
- **Board** — To do / In progress / Done columns with cross-column drag, subtask progress bars.
- **Timeline** — day/week/month zoom, today marker, summary bars aggregated from subtasks,
  drag a bar to move it or drag its ends to resize.
- **Detail panel** — status, priority, due/start date, estimate, notes, subtasks, breadcrumbs.
- **Search** — SQLite FTS5 (porter + unicode), prefix queries, `Ctrl+K` command palette.
- **Updates** — checks GitHub Releases after launch; *Install update* runs the official installer
  in place, then Taskbud restarts. Nothing installs without a click.
- Filters (Today / Upcoming / In progress / Completed / No date), light/dark/system theme, tray,
  close-to-tray, single instance, window state persistence.

## Tech stack

| Layer | Choice |
|---|---|
| Shell | mygo (pure Go, no cgo) on WebView2 — tray, global hotkey, single instance, typed IPC; a ~17 MB exe (a 7 MB download) that needs no redistributable and ships no DLL |
| Backend | Go 1.27: `modernc.org/sqlite` (pure-Go SQLite, WAL, FTS5), `net/http` for AI provider checks and the release feed, the Windows Credential Manager (`advapi32`) for the OS keychain |
| Frontend | React 19 + TypeScript (strict), Vite 8, Tailwind CSS v4, Radix primitives, dnd-kit, @tanstack/react-virtual, Zustand, date-fns, sonner, `mygo-runtime` |
| Quality | `go test` (ordering / db / models / LLM / settings / secret / hotkey / update / shell), `go vet`, `gofmt`, `node --test` (ordering parity + NL parser + hotkey recorder), `tsc --noEmit`, Biome, `python3 -m unittest discover -s tools/tests` (the release gates) |

### Layout

```
main.go               the exe: --quit / --forget-keys without ever opening a window, the single-instance
                      handover, and the UI itself (dist/, embedded with //go:embed)
internal/app/         the shell: the service the webview calls (service.go), window, tray, hotkey,
                      updater and installer (update.go), tracing
  internal/ordering/  fractional ordering keys (LexoRank-style) + rebalancing
  internal/db/        SQLite schema, FTS5 triggers, CRUD, move/cycle checks, auto-rebalance
  internal/models/    Task, the inputs (the tri-state patch), the results
  internal/llm/       OpenAI-compatible + Anthropic clients (provider config, model listing, connectivity check)
  internal/update/    update check: release-tag parsing, version compare, states (pure, unit-tested)
  internal/settings/  settings.json (non-secret)
  internal/secret/    API keys in the OS credential store (Windows Credential Manager, keeping
                      the exact credential format so saved keys survive upgrades)
  internal/hotkey/    accelerator syntax translation (what older settings.json files hold → mygo)
scripts/make-icon.mjs the app icon drawn in code (an SDF scene, zero dependencies); `npm run icon`
                      renders it into icons/icon.ico, icons/tray.png and public/app-icon.png
scripts/winres.mjs    the exe's Windows resources — the icon, the version information, the
                      manifest — as the .syso the Go linker links in
scripts/build-exe.mjs the release build: the UI, the resources, then `go build` — one script for
                      release.yml and for a local cross-build
src/                  React app
  lib/api.ts          the bridge to Go: every call the stores make, over mygo's runtime
  lib/ordering.ts     TS port of internal/ordering (optimistic inserts), shares test vectors with it
  lib/hotkey.ts       records the quick-capture accelerator from a key press
  lib/nl.ts           natural-language parser for quick capture
  store/tasks.ts      normalized store (byId + children) with optimistic create/update/delete/move
  store/selectors.ts  visible rows (filter + collapsed), board tasks, subtree progress
  views/              ListView (virtualized tree + DnD), KanbanView, TimelineView
  components/         DetailPanel, CommandPalette, QuickCapture, SettingsDialog…
```

**One source of truth, three projections.** Tasks live in a normalized Zustand store;
every mutation is applied optimistically, sent over mygo's typed IPC, and reconciled with the
canonical row Go returns (including any rebalanced `orderKey`s).

### Ordering keys

Sibling order is a base-62 fractional key (`"U"`, `"V"`, `"VU"`, …) so inserting between two
neighbours writes exactly one row. Invariants: no trailing `0`, no key is a prefix of another.
The frontend computes keys for optimistic inserts; the backend accepts a client key only when it
is canonical and really between the neighbours, otherwise it recomputes. Lists whose keys grow past
12 characters (a few hundred appends/prepends) are rebalanced transparently.

## Install (Windows, no admin)

In PowerShell 7:

```powershell
irm https://raw.githubusercontent.com/butageek/taskbud/main/tools/install.ps1 | iex
```

Downloads the latest release, verifies its SHA-256 against `SHA256SUMS.txt`, installs to `%LOCALAPPDATA%\Taskbud`, adds a Start Menu shortcut and starts Taskbud — it appears in the tray and the window opens. Nothing is written outside your profile.

**Upgrade: the same command, or Settings → Updates.** Taskbud checks GitHub Releases after launch;
the *Install update* button runs this same installer, which replaces the exe in place, closes the
running Taskbud first (gracefully, so the tray icon goes with it) and relaunches it. Your tasks and
settings are untouched. Running the command above by hand works too — it is the same script.
Installer output from an in-app update is appended to `%LOCALAPPDATA%\Taskbud\update.log` if
something goes wrong.

**Uninstall:**

```powershell
irm https://raw.githubusercontent.com/butageek/taskbud/main/tools/uninstall.ps1 | iex
```

Keeps your tasks (the database and settings in `%APPDATA%\dev.taskbud.app`) so an uninstall-then-install — or a downgrade — finds everything where it was; run the script as a file with `-PurgeData` to delete them too. An API key saved from Settings lives in Windows Credential Manager and is removed by the uninstaller.

Installed with `-InstallDir`? Pass the same `-InstallDir` to the uninstaller; it only acts on a folder that holds `taskbud.exe`.

Windows PowerShell 5.1 cannot `iex` a script with a parameter block. There, save the script and run it as a file (the same form works for `uninstall.ps1`):

```powershell
powershell -c "irm https://raw.githubusercontent.com/butageek/taskbud/main/tools/install.ps1 -OutFile $env:TEMP\taskbud-install.ps1; powershell -ExecutionPolicy Bypass -File $env:TEMP\taskbud-install.ps1"
```

Options — `-Version X.Y.Z`, `-DownloadUrl <https url>`, `-InstallDir <dir>`, `-AddToPath`, `-Force`, `-NoLaunch`, `-SkipChecksum` — are documented at the top of [`tools/install.ps1`](tools/install.ps1). Manual alternative: grab `taskbud-<version>-win64.zip` from the releases page and run the exe.

## From source

Prerequisites: Windows 10/11, [Go](https://go.dev/dl/) 1.27.3+ (the exact version is in `go.mod`; the build is pure Go, so no C toolchain), Node 22.12+ (CI uses 24), WebView2 Runtime (preinstalled on Windows 11; on Windows 10 it comes with Microsoft Edge — without it Taskbud says so and points you to Microsoft's download).

```bash
npm install
npm run build        # the UI, into dist/ — the exe embeds it at compile time
npm run build:exe    # scripts/build-exe.mjs: Windows resources + go build → release-out/taskbud.exe
```

`npm run build:exe` cross-compiles from anywhere (`GOOS=windows`, `CGO_ENABLED=0`); on Windows, run `release-out\taskbud.exe`. From another OS the result is a compile check and the subject of the release gates — a Windows exe proves nothing until it runs on Windows.

`npm run dev` serves the UI in a browser for layout work (outside the app there is no Go behind it, so loading fails softly). For hot reload *inside* the app, start a development build of the exe with `MYGO_DEV_URL=http://localhost:1420`.

Scripts: `npm run build` (typecheck + bundle), `npm test` (TS unit tests), `npm run lint`, `go test ./...` (Go unit tests), `npm run icon` (regenerate the icons: `icons/`, and the in-app `public/app-icon.png`).

Working on the code with an AI agent? [`AGENTS.md`](AGENTS.md) has the commands, conventions and release checklist.

### Releases

Push an annotated `vX.Y.Z` tag whose version matches `package.json` — the one source of the version. [`release.yml`](.github/workflows/release.yml) builds on `windows-latest` with [`scripts/build-exe.mjs`](scripts/build-exe.mjs) (pure Go, no cgo), then verifies the artefact rather than the green check: it refuses an exe that does not embed every file of `dist/` ([`tools/check_embedded.py`](tools/check_embedded.py)), that lacks the icon or the tag's version ([`tools/check_winres.py`](tools/check_winres.py)) or that imports a non-system DLL ([`tools/check_dll_imports.py`](tools/check_dll_imports.py)), and publishes `taskbud-<version>-win64.zip` + `SHA256SUMS.txt` — the two files the one-liner above fetches. CI ([`ci.yml`](.github/workflows/ci.yml)) builds and tests the UI and every Go package on Ubuntu (ending in a cross-build through the same script and the same gates), and runs the tests, the build and the gates natively on Windows, where it also parses the PowerShell scripts.

### AI provider

**Settings → AI provider** stores a provider for upcoming AI features. Pick a preset (OpenAI,
Anthropic, Ollama, LM Studio), then **Browse** to list the models the endpoint offers — paste a key
first for hosted providers, or type a model id by hand. **Test** checks the connection, **Save**
keeps it.
For local models no key is required; `ollama serve` or LM Studio's local server must be running.
`TASKBUD_API_KEY` / `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` work as environment-variable fallbacks.

### Data

`%APPDATA%\dev.taskbud.app\taskbud.db` (SQLite, WAL) and `settings.json`; the window's last
position lives beside them. The webview keeps the UI's own preferences (the view, the filter,
collapsed rows, the theme) in `%LOCALAPPDATA%\dev.taskbud.app\EBWebView`. API keys live in
Windows Credential Manager under the service `Taskbud` (`taskbud.exe --forget-keys` removes them).

## Keyboard shortcuts

| Where | Keys | Action |
|---|---|---|
| Anywhere | `Alt+Q` | Quick capture (global, configurable in Settings) |
| Anywhere | `Ctrl+N` | Quick capture (inside the app) |
| Anywhere | `Ctrl+K` | Search & command palette |
| Anywhere | `Ctrl+1/2/3` | List / Board / Timeline |
| Anywhere | `Ctrl+B` · `Ctrl+,` · `Ctrl+/` | Sidebar · Settings · Help |
| List | `↑ ↓` | Move between tasks |
| List | `Enter` · `Shift+Enter` | New task below · new subtask |
| List | `Tab` · `Shift+Tab` | Indent · Outdent |
| List | `←` `→` | Collapse/expand, jump to parent |
| List | `Space` · `Shift+click` | Toggle done · cycle status |
| List | `A–Z` · `Backspace` | Rename · delete |
| Editing | `Enter` · `Shift+Enter` · `Esc` | Save + next · line break · stop |
| Timeline | drag bar / ends | Move · resize |

## Roadmap

- Undo/redo stack across all mutations · recurring tasks · tags & saved filters
- Drag-to-schedule on the timeline · milestones · critical path
- Sync (CRDT or server) · macOS/Linux builds (mygo runs on both and the UI has no Windows-only code; the shell — keychain, installer, hotkeys — is Windows-only today)
