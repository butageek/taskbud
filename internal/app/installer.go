package app

import (
	"os"
	"path/filepath"
	"strings"

	"github.com/butageek/taskbud/internal/update"
)

// InstallerURL is the official installer, the README one-liner's script.
const InstallerURL = "https://raw.githubusercontent.com/butageek/taskbud/main/tools/install.ps1"

// installerScript is the PowerShell handed to `-Command`: download the
// official installer to a unique temp file and run it as a file, removing the
// file afterwards. Download-then-run-as-file rather than the README's
// `irm … | iex`, because `iex` cannot run a script with a `param()` block
// under Windows PowerShell 5.1 — the fallback when `pwsh` is missing.
// `-UseBasicParsing` keeps that 5.1 fallback away from its Internet Explorer
// DOM parser (Server Core). TLS 1.2 is enabled before the download: a stock
// Windows PowerShell 5.1 defaults to TLS 1.0 and GitHub refuses it, and the
// installer script that would enable TLS 1.2 is the very thing being
// downloaded.
func installerScript() string {
	return strings.Join([]string{
		"$ErrorActionPreference = 'Stop'",
		"[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12",
		"$p = Join-Path (Resolve-Path -LiteralPath $env:TEMP).Path ('taskbud-install-' + [guid]::NewGuid().ToString('N') + '.ps1')",
		"try { irm " + InstallerURL + " -UseBasicParsing -OutFile $p; & $p } finally { try { Remove-Item -LiteralPath $p -ErrorAction SilentlyContinue } catch { } }",
	}, "; ")
}

// installerArgs are the arguments of the shell installerScript runs with:
// `pwsh -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command <script>`
// — the README one-liner, hidden and non-interactive. The shell itself is
// resolved per platform in shellPath.
func installerArgs() []string {
	return []string{"-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", installerScript()}
}

// UpdateLogPath is where the installer's transcript goes:
// `%LOCALAPPDATA%\Taskbud\update.log` (next to the exe; the uninstaller
// removes the install dir).
func UpdateLogPath() string {
	dir := os.Getenv("LOCALAPPDATA")
	if dir == "" {
		dir = os.TempDir()
	}
	return filepath.Join(dir, update.InstallDir, "update.log")
}

// appendUpdateLog adds a line to update.log, creating the folder it lives in.
func appendUpdateLog(path, line string) {
	if dir := filepath.Dir(path); dir != "" {
		_ = os.MkdirAll(dir, 0o755)
	}
	if f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_APPEND, 0o666); err == nil {
		_, _ = f.WriteString(line + "\n")
		_ = f.Close()
	}
}
