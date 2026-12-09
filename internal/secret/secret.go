// Package secret keeps API keys in the OS credential store — never in
// settings files or the webview. Environment variables are a fallback for
// headless setups: TASKBUD_API_KEY, OPENAI_API_KEY, ANTHROPIC_API_KEY.
//
// It is a 1:1 port of the former Rust `core/src/secret.rs`. The store itself
// is the platform file: secret_windows.go speaks to the Windows Credential
// Manager in the exact format the Rust `keyring` crate wrote, so the keys
// users saved with earlier releases are found, and `--forget-keys` removes
// them.
package secret

import (
	"errors"
	"fmt"
	"log"
	"os"
	"strings"
)

// Service is the credential's service name. With the user name it forms the
// credential's target name on Windows, so it is a contract with every release
// that stored a key before: renaming it orphans the saved keys.
const Service = "Taskbud"

// KeyProviders are the providers whose API key may be saved.
var KeyProviders = []string{"openai", "anthropic"}

// Error is a failure of the credential store (the Rust `CoreError::Keyring`).
type Error string

func (e Error) Error() string { return "credential store: " + string(e) }

// ErrNotFound is a read or delete of a credential that was never saved.
var ErrNotFound = errors.New("no entry")

// Source is where an API key comes from.
const (
	SourceKeychain = "keychain"
	SourceEnv      = "env"
	SourceNone     = "none"
)

// credentialStore is what the platform file provides.
type credentialStore interface {
	// get returns the saved secret, or ErrNotFound when there is none.
	get(target string) (string, error)
	// set saves (or replaces) the secret under target, for user.
	set(target, user, secret string) error
	// delete removes the credential, or returns ErrNotFound.
	delete(target string) error
}

// store is installed by the platform file's init.
var store credentialStore = unsupportedStore{}

type unsupportedStore struct{}

func (unsupportedStore) get(string) (string, error) { return "", errors.New("unsupported platform") }

func (unsupportedStore) set(string, string, string) error { return errors.New("unsupported platform") }

func (unsupportedStore) delete(string) error { return errors.New("unsupported platform") }

// TargetName is the credential's target name: `<user>.<service>`, the keyring
// crate's convention for `Entry::new(Service, user)`, which is what Taskbud's
// Rust releases called.
func TargetName(provider string) string {
	return UserName(provider) + "." + Service
}

// UserName is the credential's user name, which names the provider.
func UserName(provider string) string { return fmt.Sprintf("taskbud:%s:api-key", provider) }

// SetAPIKey saves the key for provider; a blank key removes it instead.
func SetAPIKey(provider, key string) error {
	key = strings.TrimSpace(key)
	if key == "" {
		return DeleteAPIKey(provider)
	}
	if err := store.set(TargetName(provider), UserName(provider), key); err != nil {
		return Error("could not save API key: " + err.Error())
	}
	return nil
}

// DeleteAPIKey removes the saved key for provider; none saved is fine.
func DeleteAPIKey(provider string) error {
	if err := store.delete(TargetName(provider)); err != nil && !errors.Is(err, ErrNotFound) {
		return Error("could not delete API key: " + err.Error())
	}
	return nil
}

// ForgetAll removes every key Taskbud may have saved — the uninstaller's
// `--forget-keys` path — and returns how many went away. A store that cannot
// delete is reported, not fatal: the uninstaller goes on either way.
func ForgetAll() (removed int) {
	for _, provider := range KeyProviders {
		if err := DeleteAPIKey(provider); err != nil {
			log.Printf("could not remove the %s API key: %v", provider, err)
			continue
		}
		log.Printf("removed the %s API key", provider)
		removed++
	}
	return removed
}

// APIKeySource says where the key for provider would come from: a saved one,
// the environment, or nowhere. A store that cannot be read is logged and the
// environment is consulted all the same.
func APIKeySource(provider string) string {
	if _, err := store.get(TargetName(provider)); err == nil {
		return SourceKeychain
	} else if !errors.Is(err, ErrNotFound) {
		log.Printf("credential store unavailable: %v", err)
	}
	if key, _ := envKey(provider); key != "" {
		return SourceEnv
	}
	return SourceNone
}

// GetAPIKey returns the key for provider — the saved one first, else the
// environment's — or "" when there is none.
func GetAPIKey(provider string) string {
	if key, err := store.get(TargetName(provider)); err == nil {
		return key
	} else if !errors.Is(err, ErrNotFound) {
		log.Printf("credential store unavailable: %v", err)
	}
	key, _ := envKey(provider)
	return key
}

// envKey reads the environment: TASKBUD_API_KEY first, then the provider's own
// variable. As the Rust original, the first variable that is *set* decides,
// even when it is blank.
func envKey(provider string) (string, bool) {
	var names []string
	switch provider {
	case "anthropic":
		names = []string{"TASKBUD_API_KEY", "ANTHROPIC_API_KEY"}
	case "openai":
		names = []string{"TASKBUD_API_KEY", "OPENAI_API_KEY"}
	default:
		names = []string{"TASKBUD_API_KEY"}
	}
	for _, name := range names {
		if v, ok := os.LookupEnv(name); ok {
			v = strings.TrimSpace(v)
			return v, v != ""
		}
	}
	return "", false
}
