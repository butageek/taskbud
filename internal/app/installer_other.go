//go:build !windows

package app

// spawnInstaller refuses off Windows: the installer is a PowerShell script.
func spawnInstaller(string) (func() error, error) {
	return nil, ErrNotSupported
}
