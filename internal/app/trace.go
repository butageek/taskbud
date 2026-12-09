package app

import (
	"fmt"
	"io"
	"log"
	"os"
	"sync"
	"time"
)

// Tracing. `TASKBUD_TRACE=<file>` appends lifecycle events to a file: the
// release build has no console, so this is how installer and updater issues
// get diagnosed in the field. Unset, an event costs one environment lookup.
//
// When tracing is on, the standard logger writes to the same file — mygo's
// warnings and ours — so one file holds the whole story.

// TraceEnv is the variable that names the trace file.
const TraceEnv = "TASKBUD_TRACE"

var (
	traceMu  sync.Mutex
	traceOut *os.File
)

// InitTrace makes log output go to the trace file as well, when there is
// one. It returns whether tracing is on.
func InitTrace() bool {
	path, ok := traceFile()
	if !ok {
		return false
	}
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_APPEND, 0o666)
	if err != nil {
		return false
	}
	traceMu.Lock()
	old := traceOut
	traceOut = f
	// The file first: io.MultiWriter stops at the first writer that fails,
	// and a GUI-subsystem build has no usable stderr.
	log.SetOutput(io.MultiWriter(f, os.Stderr))
	traceMu.Unlock()
	if old != nil {
		_ = old.Close()
	}
	return true
}

// closeTrace restores the standard logger and closes the trace file handle, so
// tests on Windows can remove their temporary directory cleanly.
func closeTrace() {
	traceMu.Lock()
	old := traceOut
	traceOut = nil
	log.SetOutput(os.Stderr)
	traceMu.Unlock()
	if old != nil {
		_ = old.Close()
	}
}

// Trace appends a timestamped line to the trace file, when there is one.
// It never fails loudly: a trace that cannot be written is no reason to stop.
func Trace(format string, args ...any) {
	path, ok := traceFile()
	if !ok {
		return
	}
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_APPEND, 0o666)
	if err != nil {
		return
	}
	defer f.Close()
	fmt.Fprintf(f, "%s %s\n", time.Now().Format("15:04:05.000"), fmt.Sprintf(format, args...))
}

// traceFile is the path TASKBUD_TRACE names, unless it is blank.
func traceFile() (string, bool) {
	path := os.Getenv(TraceEnv)
	return path, path != ""
}
