//go:build windows

package app

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"syscall"
	"time"

	"github.com/butageek/taskbud/internal/update"
	"golang.org/x/sys/windows"
)

// CREATE_NO_WINDOW runs a console program without one: the installer must
// never flash a PowerShell window over the app.
const createNoWindow = windows.CREATE_NO_WINDOW

// spawnInstaller starts the installer hidden, with its output appended to
// update.log — a file, not a pipe: this process is gone by the time the
// installer finishes, and a broken pipe under `ErrorActionPreference = Stop`
// could abort the install. It returns what the installer wrote to, and the
// wait for its exit (the caller waits on it).
func spawnInstaller(version string) (func() error, error) {
	logPath := UpdateLogPath()
	if dir := filepath.Dir(logPath); dir != "" {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return nil, err
		}
	}
	out, err := os.OpenFile(logPath, os.O_WRONLY|os.O_CREATE|os.O_APPEND, 0o666)
	if err != nil {
		return nil, err
	}
	defer out.Close()
	fmt.Fprintf(out, "=== Taskbud %s: installing v%s — %s ===\n", update.Current, version, time.Now().UTC().Format("2006-01-02 15:04:05 UTC"))

	cmd := exec.Command(shellPath(), installerArgs()...)
	// The child gets its own copies of the handle (os/exec duplicates the
	// ones it passes), so closing ours above is safe; stdout and stderr
	// being the same file, both append to it in order.
	cmd.Stdout = out
	cmd.Stderr = out
	cmd.SysProcAttr = &syscall.SysProcAttr{CreationFlags: createNoWindow}
	if err := cmd.Start(); err != nil {
		return nil, fmt.Errorf("cannot start the update installer: %w", err)
	}
	return cmd.Wait, nil
}

// shellPath is PowerShell 7 if it is on `PATH` (or in its default install
// location — this process' environment may predate the installer adding it),
// else Windows PowerShell 5.1, which every Windows machine has. Always an
// absolute path when one is known: a bare name would let a planted
// `pwsh.exe` in the working directory hijack the call.
func shellPath() string {
	if paths, ok := os.LookupEnv("PATH"); ok {
		for _, dir := range filepath.SplitList(paths) {
			if candidate := filepath.Join(dir, "pwsh.exe"); isFile(candidate) {
				return candidate
			}
		}
	}
	if p := inDir("ProgramFiles", "PowerShell", "7", "pwsh.exe"); p != "" {
		return p
	}
	if p := inDir("SystemRoot", "System32", "WindowsPowerShell", "v1.0", "powershell.exe"); p != "" {
		return p
	}
	return "powershell.exe"
}

// inDir returns the file at dir/rest, dir being the variable's value, when it
// exists.
func inDir(variable string, rest ...string) string {
	base, ok := os.LookupEnv(variable)
	if !ok {
		return ""
	}
	path := filepath.Join(append([]string{base}, rest...)...)
	if !isFile(path) {
		return ""
	}
	return path
}

func isFile(path string) bool {
	info, err := os.Stat(path)
	return err == nil && info.Mode().IsRegular()
}
