// Builds taskbud.exe the way release.yml does, from package.json — the one
// source of the version:
//
//   1. the Windows resources (scripts/winres.mjs): the icon group and the
//      version information, written to rsrc_windows_amd64.syso beside main.go
//      for the Go linker;
//   2. `go build`, cross-compiled without cgo, stripped, a GUI-subsystem
//      binary, with mygo's identity linked in through its ldflags hooks:
//      the app's name, version and identifier, and `production=1`, without
//      which mygo treats a plain `go build` as a development build (web
//      inspector on, localhost pages trusted);
//   3. the release gates on the result.
//
// Usage, from the repo root, after `npm run build` put the UI in dist/:
//     node scripts/build-exe.mjs [--out <file>] [--goarch amd64|arm64] [--no-gates]
// The default output is release-out/taskbud.exe (gitignored). GOOS is always
// windows: phase one is Windows-only. The build ends with the release gates
// (tools/check_dll_imports.py, check_embedded.py, check_winres.py) on the
// result — the workflows pass --no-gates and run the same three as their own
// steps, each a named check.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { buildSyso, parseIco, versionStrings } from "./winres.mjs";

// Names are contracts (AGENTS.md): the identifier decides where users' data
// lives and what the credentials are named, the file name is what
// tools/install.ps1 and tools/package.py ship, the product name is what
// Windows shows. They are mirrored in internal/app (Identifier) and tools/.
const PRODUCT = { name: "Taskbud", exeName: "taskbud.exe", identifier: "dev.taskbud.app", companyName: "butageek" };

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function arg(name, fallback) {
  const argv = process.argv.slice(2);
  const at = argv.indexOf(name);
  return at >= 0 && argv[at + 1] ? argv[at + 1] : fallback;
}

const goarch = arg("--goarch", "amd64");
const out = resolve(root, arg("--out", join("release-out", PRODUCT.exeName)));
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
if (!/^\d+\.\d+\.\d+$/.test(pkg.version)) {
  fail(`package.json's version must be X.Y.Z, got ${JSON.stringify(pkg.version)}`);
}
if (!existsSync(join(root, "dist", "index.html"))) {
  fail("dist/index.html is missing: the exe embeds the UI, so run `npm run build` first");
}
const copyright = readFileSync(join(root, "LICENSE"), "utf8").match(/^Copyright .*$/m)?.[0];
if (!copyright) fail("LICENSE has no copyright line");

// 1. The resources.
const sysoPath = join(root, `rsrc_windows_${goarch}.syso`);
const syso = buildSyso({
  images: parseIco(readFileSync(join(root, "icons", "icon.ico"))),
  version: pkg.version,
  strings: versionStrings(
    { description: pkg.description, version: pkg.version, copyright },
    { productName: PRODUCT.name, exeName: PRODUCT.exeName, companyName: PRODUCT.companyName },
  ),
  identifier: PRODUCT.identifier,
  goarch,
});
writeFileSync(sysoPath, syso);
console.log(`wrote ${sysoPath.slice(root.length + 1)} (${(syso.length / 1024).toFixed(1)} KB)`);

// 2. The binary.
const ldflags = [
  "-s",
  "-w",
  "-H=windowsgui",
  "-X",
  "github.com/egoist/mygo.production=1",
  "-X",
  `github.com/egoist/mygo.packageName=${PRODUCT.name}`,
  "-X",
  `github.com/egoist/mygo.packageVersion=${pkg.version}`,
  "-X",
  `github.com/egoist/mygo.packageIdentifier=${PRODUCT.identifier}`,
].join(" ");
mkdirSync(dirname(out), { recursive: true });
const go = findGo();
const build = spawnSync(
  go,
  ["build", "-trimpath", "-ldflags", ldflags, "-o", out, "."],
  { cwd: root, stdio: "inherit", env: { ...process.env, GOOS: "windows", GOARCH: goarch, CGO_ENABLED: "0" } },
);
if (build.error) fail(`cannot run go: ${build.error.message}`);
if (build.status !== 0) process.exit(build.status ?? 1);

console.log(`built ${out.slice(root.length + 1)} v${pkg.version} (${(readFileSync(out).length / 1024 / 1024).toFixed(1)} MB)`);

// 3. The release gates, on what was just built — the same three release.yml
//    runs as its own steps. A Windows exe proves nothing until it runs on
//    Windows, but these do not need it to.
if (!process.argv.includes("--no-gates")) {
  const python = ["python3", "python"].find((p) => spawnSync(p, ["--version"]).status === 0);
  if (!python) {
    console.warn("SKIP the release gates: no python3 on PATH (CI runs them as its own steps)");
  } else {
    for (const args of [
      ["tools/check_dll_imports.py", out],
      ["tools/check_embedded.py", out],
      ["tools/check_winres.py", out, pkg.version],
    ]) {
      const gate = spawnSync(python, args, { cwd: root, stdio: "inherit" });
      if (gate.error) fail(`cannot run ${args[0]}: ${gate.error.message}`);
      if (gate.status !== 0) process.exit(gate.status ?? 1);
    }
  }
}

function fail(message) {
  console.error(`FAIL: ${message}`);
  process.exit(1);
}

// findGo is the Go toolchain on PATH, else the per-user one (~/.local/go/bin,
// where this project's WSL setup keeps it).
function findGo() {
  if (process.env.GO) return process.env.GO;
  const local = join(homedir(), ".local", "go", "bin", "go");
  if (spawnSync("go", ["version"]).status === 0) return "go";
  if (existsSync(local)) return local;
  fail("no Go toolchain found: put go on PATH or set GO=<path to go>");
}
