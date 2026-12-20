# AGENTS.md

Guidance for AI coding agents working in this repository. [`README.md`](README.md) is the
user-facing documentation (features, install, architecture overview); this file is about how to
work on the code: what to run, what the owner's workflow is, and which rules are load-bearing.

## What this is

Taskbud — a Windows desktop app for hierarchical todos with one subtask level (Go 1.27 + React 19
on [mygo](https://github.com/egoist/mygo), which shows the UI in WebView2): quick capture,
list and board views over one tree. Phase one is Windows-only. The domain (`internal/`)
and the UI (`src/`) are kept platform-independent on purpose; only the `_windows.go` file (the
installer) and the desktop glue in `internal/app/run.go` are Windows-bound.

## Development environment — read this first

- The repo is edited in **WSL on a Windows machine**. The owner's rule: **do not install or use
  toolchains on the Windows side** (MSVC, Visual Studio, WebView2 SDK, artefacts). They were
  removed deliberately; builds happen in GitHub Actions, not locally.
- Go lives in WSL, per user: `~/.local/go/bin/go` (the version is the `go` line of `go.mod`).
  Make sure `$HOME/.local/go/bin` is on `PATH`; `scripts/build-exe.mjs` falls back to that path
  when `go` is not on it. Nothing needs cgo, so no C toolchain either.
- The Windows app is built by CI: `ci.yml` on every push to `main`, `release.yml` on a `v*`
  tag, both on `windows-latest`. A cross-compile from WSL (`npm run build:exe`) is a compile
  check that also runs the release gates — it proves nothing about the shipped exe until it
  runs on Windows.
- **The owner tests manually on Windows** by installing the release with the one-liner in the
  README. Agents don't drive the Windows GUI; make the change, get CI and the release green,
  verify the artefact (see *Releasing*), and hand over.

## Commands

Everything below runs in WSL. CI runs the same things — run them before pushing.

| Command | Verifies |
|---|---|
| `npm ci` | Install exactly what `package-lock.json` says (Node 22.12+, CI uses 24) |
| `npm run check` | Biome (lint + format) on `src/`, then `tsc --noEmit`. Infos are tolerated; errors are not |
| `npm test` | TS unit tests (`node --test`, `src/**/*.test.ts`): ordering parity, constraints, NL parser, hotkey recorder, store |
| `npm run build` | Typecheck + Vite bundle into `dist/`. **Run it first**: `main.go` embeds `dist/`, so the root Go package does not compile without it |
| `go vet ./...` · `GOOS=windows GOARCH=amd64 go vet ./...` | Lint every package for Linux, and again for Windows, which compiles the Windows-only files |
| `go test ./...` | Go unit tests: ordering, db/FTS5, models, settings, hotkey, update, the shell's service and updater |
| `gofmt -l .` | Go formatting (must print nothing) |
| `python3 -m unittest discover -s tools/tests` | Tests for the release gates (`tools/check_*.py`) |
| `npm run icon` | Regenerate every icon from `scripts/make-icon.mjs`: `icons/icon.ico`, `icons/tray.png`, `public/app-icon.png` |
| `npm run build:exe` | After `npm run build`: `scripts/build-exe.mjs` writes the Windows resources and cross-compiles `release-out/taskbud.exe`, the release way |
| `npm run dev` | The UI in a browser, for layout work (no Go behind it there; calls fail softly) |

README → *Layout*, *Ordering keys* and *One source of truth, two projections* describe the
architecture; read those before changing `internal/ordering`, `internal/db`, `src/lib/ordering.ts`
or the store.

## Where things live

```
main.go        the exe: --quit without a window, the single-instance handover, the embedded UI
internal/      the domain packages:
               ordering, db (SQLite + FTS5), models (the tri-state patch), settings,
               update (the pure half), hotkey (accelerator syntax), app (the shell: the service the
               webview calls, window, tray, hotkey, updater + installer, trace)
src/           React app: lib/ (ordering port, subtask/date constraints, NL parser, api bridge,
               hotkey recorder), store/ (Zustand, FIFO-serialized optimistic mutations),
               views/, components/
scripts/       make-icon.mjs — the app icon drawn in code (zero dependencies, by design);
               winres.mjs — the exe's Windows resources; build-exe.mjs — the release build
icons/         generated: icon.ico (the exe's icon) and tray.png
tools/         install.ps1 / uninstall.ps1 (irm | iex, must stay self-contained), package.py,
               check_dll_imports.py / check_embedded.py / check_winres.py (the release gates) + tests
.github/       ci.yml, release.yml — their header comments explain every non-obvious choice; read them before editing them
```

## Conventions

- **Style.** TypeScript strict; Biome config in `biome.json` (2 spaces, double quotes, semicolons,
  110 columns). Go: `gofmt`, `go vet` clean on Linux and on Windows, idiomatic errors (`errors.Is`
  and typed errors over strings). Python and PowerShell: stdlib only — the tools run on users'
  machines and bare CI runners.
- **Comments explain why.** Design rationale, business rules, non-obvious behaviour and lessons
  learned stay in the code; `release.yml`'s header is the house example. Don't strip them when
  refactoring, and don't add narration of what the next line obviously does.
- **Commits.** An imperative subject that says what changed and why in one line (`release.yml:
  stage release artifacts in release-out/ (vite build empties dist/)`), a body with the
  rationale. One concern per commit.
- **Tests travel in pairs.** The ordering-key test vectors are duplicated in
  `internal/ordering/ordering_test.go` and `src/lib/ordering.test.ts` on purpose — the TS port
  must behave like the Go original. Change one, change the other.
- **Icons and resources are generated.** Never edit a PNG or the `.ico` in `icons/`, nor
  `public/app-icon.png`, by hand; change the scene in `scripts/make-icon.mjs` and run
  `npm run icon`. `public/app-icon.png` is tracked on purpose (it is what the UI loads); the
  root `app-icon.png` is the generated source and is ignored. The `.syso` is generated for every
  build and ignored.
- **Names are contracts.** Renaming any of these is a migration, not a refactor:
  - the bundle identifier `dev.taskbud.app` decides where users' data lives
    (`%APPDATA%\dev.taskbud.app`) and where the webview keeps the UI's preferences
    (`%LOCALAPPDATA%\dev.taskbud.app\EBWebView`);
  - `taskbud-<version>-win64.zip` is what `tools/install.ps1` downloads;
  - the page origin `http://tauri.localhost`: WebView2 keys localStorage by origin, and the UI's
    preferences live there, which is why the UI is served from a scheme named `tauri`.
- **Permissions.** The webview gets nothing by default. It can call exactly the exported methods
  of `internal/app.Service` — mygo exposes *every* exported method of the bound value, so add
  none to that type casually — and the served Content-Security-Policy (`internal/app/run.go`)
  lets it run its own scripts and nothing else: no network (`connect-src 'self'`), so
  every backend call goes through Go.

## Updates

Same pattern as pound and maxtokens: **the portable exe is the install unit and the official
installer is the upgrader**; the app's "Install update" only runs `tools/install.ps1`.

- `internal/update` is the pure half — `releases/latest` tag parsing, the strict
  `major.minor.patch` compare, the states and the strings the settings dialog shows. It is the
  half `go test` covers; the one network call is never exercised by a test. `internal/app/
  update.go` is the shell half: the startup check (3 s after the tray is up), the
  `taskbud:update` event, and spawning the installer.
- A check is a GET of `api.github.com/repos/butageek/taskbud/releases/latest` with
  `User-Agent: taskbud/<version>`. Only a strict three-part numeric tag newer than the running
  version is offered; garbage and prereleases are "not newer", so a bad tag is never installed.
- Installing spawns PowerShell (hidden, `CREATE_NO_WINDOW`, absolute path, `pwsh` then Windows
  PowerShell 5.1) which enables TLS 1.2 (stock 5.1 defaults to TLS 1.0, which GitHub refuses),
  downloads `tools/install.ps1` to TEMP, and runs it as a file — `irm | iex` cannot carry a
  `param()` block on 5.1. The installer quits this process at its replace step (`taskbud.exe
  --quit`, see the script) and relaunches it. If the installer exits while the app is still alive
  it gave up; the state becomes `install_failed` and the dialog points at
  `%LOCALAPPDATA%\Taskbud\update.log` (stdout+stderr appended there).
- `releases/latest` must always point at the newest **stable** release: the checker trusts it.
  Re-pushing a tag replaces that release, so the idempotent release.yml stays correct.

## Releasing

1. Bump the version in `package.json` — the one source — and the two root `"version"` lines in
   `package-lock.json`. `scripts/build-exe.mjs` puts it into the exe's version resource and
   hands it to mygo (`-ldflags -X`), which the app reports and the updater compares. Run the
   commands above.
2. Commit. Tag an **annotated** `vX.Y.Z` whose message is the release notes, written strictly in
   categorized changelog format (see *Release notes* below). Always pass `--cleanup=verbatim` so
   git does not strip Markdown `###` headings as comments (e.g.
   `git tag -a vX.Y.Z --cleanup=verbatim -F -`). The workflow refuses a tag message under 80 bytes
   or one identical to the commit message.
3. `git push origin main && git push origin vX.Y.Z`. CI and Release run in parallel; watch with
   `gh run watch <id> --repo butageek/taskbud --exit-status`.
4. Verify the artefact, not just the green check: `releases/latest` resolves to the tag; the
   zip matches `SHA256SUMS.txt`; `tools/check_dll_imports.py`, `tools/check_embedded.py` and
   `tools/check_winres.py <exe> <version>` pass; then install it on Windows.

### Release notes format

Release notes must only list what changed since the previous tag, grouped under Markdown level-3
category headings:

- `### Added` — new features or capabilities
- `### Changed` — behaviour, UI, or UX updates to existing features
- `### Fixed` — bug fixes
- `### Removed` — removed features or behaviours

Rules:
- Include **only** the categories that apply to the release — omit empty sections.
- No title line, prose intro, summary paragraph, or marketing filler — start directly with the
  first `### <Category>` heading.
- Write concise, factual, user-facing bullet points describing what changed.
- Always pass `--cleanup=verbatim` when creating the annotated tag; without it, `git tag` strips
  lines starting with `#` and drops every category heading.
- To fix notes on an already-published release, use `gh release edit <tag> --notes ...` instead of
  force-pushing the tag — pushing any `v*` tag retriggers `release.yml` and marks it `latest`.

## Rules that are load-bearing — do not undo

- **Pure Go, `CGO_ENABLED=0`, never ship a DLL.** mygo reaches the WebView2 Runtime through the
  runtime's own client library, not Microsoft's `WebView2Loader.dll`, and Go links its runtime
  statically, so the exe needs neither a redistributable nor a DLL beside it — which is why
  user machines never see `STATUS_DLL_NOT_FOUND`. `tools/check_dll_imports.py` is the gate (the
  last builds imported `kernel32.dll` alone). Anything that brings cgo or a loader DLL back
  breaks that.
- **Build with `scripts/build-exe.mjs`, never a bare `go build`.** Three things only the script
  does, each with a failure mode that looks like success:
  1. `-X github.com/egoist/mygo.production=1` — without it mygo treats the exe as a development
     build (web inspector on, localhost pages trusted to call Go).
  2. The identity — `-X github.com/egoist/mygo.packageName/Version/Identifier` — from
     `package.json`; the updater's `Current` and the single-instance key come from it.
  3. `rsrc_windows_amd64.syso` (`scripts/winres.mjs`): the icon the Start menu shortcut and
     mygo's windows load, and the version information Explorer shows. Without it the exe has
     Windows' default icon and no version.
- **The UI must be built before the exe.** `main.go` embeds `dist/` (`//go:embed all:dist`); the
  root package does not compile when `dist/` is missing, and CI therefore builds the UI first.
- **Release artefacts are staged in `release-out/`, never `dist/`** — Vite owns `dist/` and
  empties it on every build.
- **Release gates:** the exe must embed every file in `dist/`, by name and by content
  (`check_embedded.py`; the v0.1.0 lesson: a file missing from a fresh checkout's `dist/` shipped
  as a broken image), must carry the icon group and the tag's version (`check_winres.py`), and
  must import only the system DLLs in `tools/check_dll_imports.py`'s allowlist.
- **`.gitignore` keeps `app-icon.png` anchored (`/app-icon.png`).** Unanchored, it also ignored
  `public/app-icon.png`; the file was never committed and v0.1.0 shipped with broken images in
  the sidebar and the empty list. The embed-every-file gate exists because of this.
- **The page keeps its origin and its WebView2 profile** (`tauri://localhost`, served by
  `internal/app/run.go`; `%LOCALAPPDATA%\dev.taskbud.app\EBWebView`). localStorage is per origin
  and per profile: moving either one loses every user's view, filter, collapsed rows and theme.
- **The WebView2 Runtime is a prerequisite, and its absence is reported.** `mygo.NewWindow` panics
  without a webview; `internal/app/run.go` asks `mygo.WebViewAvailable()` first and tells the user
  where the runtime comes from instead.
- **Subtasks stay one level deep and inside their parent's date window.** A subtask cannot have
  subtasks, a task with subtasks cannot be nested under another task, a subtask's start date cannot
  precede its parent's start date, and a subtask's due date cannot fall after its parent's due
  date (missing dates impose no bound). `internal/db/db.go` is authoritative
  (`validateParent`, `validateSubtaskDates`, applied on create, update—both the subtask and its
  children—and move); `src/store/tasks.ts` rejects invalid optimistic mutations; and the UI
  disables invalid nesting/indent/drop targets and date choices via `src/lib/constraints.ts`,
  `ListView`, `TaskRow`, `DetailPanel`, `TaskContextMenu`, and `DatePicker`. Keep the three layers
  in sync and covered by `internal/db/db_test.go` and `src/lib/constraints.test.ts`.
- **Desktop shell lifecycle invariants (`internal/app/`).** Keep three mygo constraints intact:
  1. Closing the main window with `CloseToTray` off (or no tray) must call `mygo.App.Quit()` —
     the hidden quick-capture window stays alive, so mygo's last-window-closed hook never fires
     on its own.
  2. `mygo.App.OnWillQuit` must destroy `s.tray` so Windows does not leave a ghost tray icon on
     quit or upgrade.
  3. `App.Settings()` must stay lock-free (`atomic.Pointer`), never sharing `saveMu` with
     `SaveSettings` — hotkey registration blocks on the main UI thread, where `OnClose` reads
     settings, so sharing a mutex causes an AB-BA deadlock. Keep window-handle mutations and reads
     (`s.win`, `s.capture`) marshaled onto the main thread (`mygo.RunOnMain`).
