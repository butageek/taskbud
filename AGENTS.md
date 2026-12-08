# AGENTS.md

Guidance for AI coding agents working in this repository. [`README.md`](README.md) is the
user-facing documentation (features, install, architecture overview); this file is about how to
work on the code: what to run, what the owner's workflow is, and which rules are load-bearing.

## What this is

Taskbud — a Windows desktop app for hierarchical todos (Tauri 2 + React 19 + Rust): quick capture,
list / board / timeline views over one tree. Phase one is
Windows-only. The domain crate (`core/`) and the UI (`src/`) are kept platform-independent on
purpose; only `src-tauri/` is Windows-bound.

## Development environment — read this first

- The repo is edited in **WSL on a Windows machine**. The owner's rule: **do not install or use
  toolchains on the Windows side** (MSVC, Visual Studio, WebView2 SDK, artefacts). They were
  removed deliberately; builds happen in GitHub Actions, not locally.
- The Windows app is built only by CI: `ci.yml` on every push to `main`, `release.yml` on a `v*`
  tag, both on `windows-latest` MSVC. A `cargo build` of the Tauri crate from WSL is a compile
  check at most — it proves nothing about the shipped exe.
- **The owner tests manually on Windows** by installing the release with the one-liner in the
  README. Agents don't drive the Windows GUI; make the change, get CI and the release green,
  verify the artefact (see *Releasing*), and hand over.

## Commands

Everything below runs in WSL. CI runs the same things — run them before pushing.

| Command | Verifies |
|---|---|
| `npm ci` | Install exactly what `package-lock.json` says (Node 22.12+, CI uses 24) |
| `npm run check` | Biome (lint + format) on `src/`, then `tsc --noEmit`. Infos are tolerated; errors are not |
| `npm test` | TS unit tests (`node --test`, `src/**/*.test.ts`): ordering parity, NL parser, tree flattening |
| `npm run build` | Typecheck + Vite bundle into `dist/` |
| `npm run lint` · `npm run format` | Biome check · Biome format (write) on `src/` |
| `cargo fmt --all --check` | Rust formatting (both crates) |
| `cargo clippy -p taskbud-core --all-targets -- -D warnings` | Lint the domain crate (needs webkit2gtk for the Tauri crate, so that one is CI-only) |
| `cargo test -p taskbud-core` | Rust unit tests: ordering, SQLite/FTS5, LLM provider config, settings |
| `python3 -m unittest discover -s tools/tests` | Tests for the release gate `tools/check_dll_imports.py` |
| `npm run icon` | Regenerate every icon from `scripts/make-icon.mjs` — then delete the untracked `src-tauri/icons/android/` and `ios/` folders the CLI also creates |
| `npm run tauri dev` | The app with hot reload — Windows only, owner-run |

## Where things live

```
core/        taskbud-core — the domain: models, SQLite (WAL, FTS5), fractional ordering, LLM provider config, settings, keychain, the updater's pure logic (update.rs)
src-tauri/   the shell: window, tray, global hotkey, single instance, typed IPC commands (commands.rs), the updater's threads/installer (update.rs)
src/         React app: lib/ (ordering port, NL parser), store/ (Zustand, optimistic mutations), views/, components/
scripts/     make-icon.mjs — the app icon drawn in code (zero dependencies, by design)
tools/       install.ps1 / uninstall.ps1 (irm | iex, must stay self-contained), package.py, check_dll_imports.py + tests
.github/     ci.yml, release.yml — their header comments explain every non-obvious choice; read them before editing them
```

README → *Layout*, *Ordering keys* and *One source of truth, three projections* describe the
architecture; read those before changing `core/src/ordering.rs`, `src/lib/ordering.ts` or the store.

## Conventions

- **Style.** TypeScript strict; Biome config in `biome.json` (2 spaces, double quotes, semicolons,
  110 columns). Rust: rustfmt default, clippy clean with `-D warnings`. Python and PowerShell:
  stdlib only — the tools run on users' machines and bare CI runners.
- **Comments explain why.** Design rationale, business rules, non-obvious behaviour and lessons
  learned stay in the code; `release.yml`'s header is the house example. Don't strip them when
  refactoring, and don't add narration of what the next line obviously does.
- **Commits.** An imperative subject that says what changed and why in one line (`release.yml:
  stage release artifacts in release-out/ (vite build empties dist/)`), a body with the
  rationale. One concern per commit.
- **Tests travel in pairs.** The ordering-key test vectors are duplicated in
  `core/src/ordering.rs` and `src/lib/ordering.test.ts` on purpose — the TS port must behave like
  the Rust original. Change one, change the other.
- **Icons are generated.** Never edit a PNG in `src-tauri/icons/` or `public/app-icon.png` by
  hand; change the scene in `scripts/make-icon.mjs` and run `npm run icon`. `public/app-icon.png`
  is tracked on purpose (it is what the UI loads); the root `app-icon.png` is the generated
  source and is ignored.
- **Names are contracts.** The bundle identifier `dev.taskbud.app` decides where users' data
  lives (`%APPDATA%\dev.taskbud.app`), the keychain service name `Taskbud` where their API key
  lives, and `taskbud-<version>-win64.zip` is what `tools/install.ps1` downloads. Renaming any of
  them is a migration, not a refactor.
- **Secrets.** API keys go to the OS keychain via `core/src/secret.rs` and never to the webview,
  `settings.json`, logs, or the repository.
- **Permissions.** The webview gets nothing by default: anything a plugin or window call needs
  must be listed in `src-tauri/capabilities/default.json`.

## Updates

Same pattern as pound and maxtokens: **the portable exe is the install unit and the official
installer is the upgrader**; the app's "Install update" only runs `tools/install.ps1`.

- `core/src/update.rs` is the pure half — `releases/latest` tag parsing, the strict
  `major.minor.patch` compare, the states and the strings the settings dialog shows. It is the
  half `cargo test -p taskbud-core` covers (CI runs that on Linux); the one network call is never
  exercised by a test. `src-tauri/src/update.rs` is the shell half: the startup check thread
  (3 s after the tray is up), the `taskbud:update` event, and spawning the installer.
- A check is a GET of `api.github.com/repos/butageek/taskbud/releases/latest` with
  `User-Agent: taskbud/<version>`. Only a strict three-part numeric tag newer than the running
  version is offered; garbage and prereleases are "not newer", so a bad tag is never installed.
- Installing spawns PowerShell (hidden, absolute path, `pwsh` then Windows PowerShell 5.1) which
  downloads `tools/install.ps1` to TEMP and runs it as a file — `irm | iex` cannot carry a
  `param()` block on 5.1. The installer quits this process at its replace step
  (`taskbud.exe --quit`, see the script) and relaunches it. If the installer exits while the app
  is still alive it gave up; the state becomes `install_failed` and the dialog points at
  `%LOCALAPPDATA%\Taskbud\update.log` (stdout+stderr appended there).
- `releases/latest` must always point at the newest **stable** release: the checker trusts it.
  Re-pushing a tag replaces that release, so the idempotent release.yml stays correct.

## Releasing

1. Bump the version in **both** `Cargo.toml` (`[workspace.package] version`) and `package.json`
   — `tauri.conf.json` reads its version from `package.json`. Run `cargo update -w --offline` so
   `Cargo.lock` follows, and update the two root `"version"` lines in `package-lock.json`. Run
   the commands above.
2. Commit. Tag an **annotated** `vX.Y.Z` whose message is the release notes, written strictly in
   categorized changelog format (see *Release notes* below). Always pass `--cleanup=verbatim` so
   git does not strip Markdown `###` headings as comments (e.g.
   `git tag -a vX.Y.Z --cleanup=verbatim -F -`). The workflow refuses a tag message under 80 bytes
   or one identical to the commit message.
3. `git push origin main && git push origin vX.Y.Z`. CI and Release run in parallel; watch with
   `gh run watch <id> --repo butageek/taskbud --exit-status`.
4. Verify the artefact, not just the green check: `releases/latest` resolves to the tag; the
   zip matches `SHA256SUMS.txt`; `python3 tools/check_dll_imports.py <exe>` passes; the exe
   embeds every file of `dist/` by name.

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

- **MSVC only, never windows-gnu/mingw.** Mingw cannot link Microsoft's static WebView2 loader,
  so the exe needs `WebView2Loader.dll` and dies at startup on user machines.
- **Build with `npx tauri build --no-bundle`, never plain cargo.** The CLI compiles `tauri` with
  `custom-protocol`, which embeds `dist/`; without it the window loads `localhost:1420`.
- **Static CRT** (`RUSTFLAGS=-C target-feature=+crt-static`): user machines may lack the VC++
  redistributable.
- **Release artefacts are staged in `release-out/`, never `dist/`** — Vite owns `dist/` and
  empties it on every build.
- **Release gates:** the exe must embed the UI's hashed asset *and every file in `dist/`*, and
  must import only the system DLLs in `tools/check_dll_imports.py`'s allowlist.
- **`.gitignore` keeps `app-icon.png` anchored (`/app-icon.png`).** Unanchored, it also ignored
  `public/app-icon.png`; the file was never committed and v0.1.0 shipped with broken images in
  the sidebar and the empty list. The embed-every-file gate exists because of this.
