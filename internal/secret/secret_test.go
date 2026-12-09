package secret

import (
	"errors"
	"fmt"
	"os"
	"reflect"
	"strings"
	"testing"
)

// fakeStore is a credential store for the tests: target → secret.
type fakeStore struct {
	secrets map[string]string
	users   map[string]string
	err     error // every call fails with it when set
	deleted []string
}

func (f *fakeStore) get(target string) (string, error) {
	if f.err != nil {
		return "", f.err
	}
	if s, ok := f.secrets[target]; ok {
		return s, nil
	}
	return "", notFound()
}

func (f *fakeStore) set(target, user, secret string) error {
	if f.err != nil {
		return f.err
	}
	f.secrets[target], f.users[target] = secret, user
	return nil
}

func (f *fakeStore) delete(target string) error {
	if f.err != nil {
		return f.err
	}
	f.deleted = append(f.deleted, target)
	if _, ok := f.secrets[target]; !ok {
		return notFound()
	}
	delete(f.secrets, target)
	return nil
}

// notFound is what a store says for a missing entry, as the Windows one does.
func notFound() error { return fmt.Errorf("%w (Windows ERROR_NOT_FOUND)", ErrNotFound) }

// withStore swaps the store in for one test, with every key variable unset
// (a set-but-blank TASKBUD_API_KEY would decide the lookup, as in production).
func withStore(t *testing.T, f *fakeStore) {
	t.Helper()
	for _, name := range []string{"TASKBUD_API_KEY", "OPENAI_API_KEY", "ANTHROPIC_API_KEY"} {
		old, had := os.LookupEnv(name)
		if err := os.Unsetenv(name); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() {
			if had {
				_ = os.Setenv(name, old)
			}
		})
	}
	old := store
	store = f
	t.Cleanup(func() { store = old })
}

func TestTargetNameMatchesTheKeyringConvention(t *testing.T) {
	// `Entry::new("Taskbud", "taskbud:openai:api-key")` stored under
	// "<user>.<service>".
	if got := TargetName("openai"); got != "taskbud:openai:api-key.Taskbud" {
		t.Fatalf("target = %q", got)
	}
	if got := TargetName("anthropic"); got != "taskbud:anthropic:api-key.Taskbud" {
		t.Fatalf("target = %q", got)
	}
}

func TestSetSavesTrimmedAndBlankDeletes(t *testing.T) {
	f := &fakeStore{secrets: map[string]string{}, users: map[string]string{}}
	withStore(t, f)
	if err := SetAPIKey("openai", "  sk-1  "); err != nil {
		t.Fatal(err)
	}
	if f.secrets["taskbud:openai:api-key.Taskbud"] != "sk-1" || f.users["taskbud:openai:api-key.Taskbud"] != "taskbud:openai:api-key" {
		t.Fatalf("stored = %v / %v", f.secrets, f.users)
	}
	if err := SetAPIKey("openai", "   "); err != nil {
		t.Fatal(err)
	}
	if len(f.secrets) != 0 || !reflect.DeepEqual(f.deleted, []string{"taskbud:openai:api-key.Taskbud"}) {
		t.Fatalf("a blank key deletes: %v %v", f.secrets, f.deleted)
	}
	// Deleting a key that was never saved is fine.
	if err := DeleteAPIKey("anthropic"); err != nil {
		t.Fatal(err)
	}
}

func TestStoreErrorsAreReported(t *testing.T) {
	f := &fakeStore{secrets: map[string]string{}, users: map[string]string{}, err: errors.New("Windows error code 5")}
	withStore(t, f)
	if err := SetAPIKey("openai", "k"); err == nil || err.Error() != "credential store: could not save API key: Windows error code 5" {
		t.Fatalf("set err = %v", err)
	}
	if err := DeleteAPIKey("openai"); err == nil || err.Error() != "credential store: could not delete API key: Windows error code 5" {
		t.Fatalf("delete err = %v", err)
	}
	if got := ForgetAll(); got != 0 {
		t.Fatalf("a failing store removes nothing, counted %d", got)
	}
}

func TestSourceAndKeyPreferTheStoreThenTheEnvironment(t *testing.T) {
	f := &fakeStore{secrets: map[string]string{}, users: map[string]string{}}
	withStore(t, f)
	if got := APIKeySource("openai"); got != SourceNone {
		t.Fatalf("empty store, empty env: %q", got)
	}
	if got := GetAPIKey("openai"); got != "" {
		t.Fatalf("key = %q", got)
	}

	t.Setenv("OPENAI_API_KEY", " sk-env ")
	if got := APIKeySource("openai"); got != SourceEnv {
		t.Fatalf("env: %q", got)
	}
	if got := GetAPIKey("openai"); got != "sk-env" {
		t.Fatalf("env key = %q", got)
	}
	// Anthropic's variable is its own; TASKBUD_API_KEY serves every provider.
	if got := APIKeySource("anthropic"); got != SourceNone {
		t.Fatalf("anthropic: %q", got)
	}
	t.Setenv("ANTHROPIC_API_KEY", "sk-ant")
	if got := GetAPIKey("anthropic"); got != "sk-ant" {
		t.Fatalf("anthropic key = %q", got)
	}
	if got := GetAPIKey("ollama"); got != "" {
		t.Fatalf("other provider key = %q", got)
	}
	// TASKBUD_API_KEY comes first, and a set-but-blank one decides.
	t.Setenv("TASKBUD_API_KEY", "")
	if got := GetAPIKey("openai"); got != "" {
		t.Fatalf("a blank TASKBUD_API_KEY wins over OPENAI_API_KEY: %q", got)
	}
	t.Setenv("TASKBUD_API_KEY", "sk-both")
	if got := GetAPIKey("ollama"); got != "sk-both" {
		t.Fatalf("TASKBUD_API_KEY key = %q", got)
	}

	// The store beats the environment.
	if err := SetAPIKey("openai", "sk-saved"); err != nil {
		t.Fatal(err)
	}
	if got := APIKeySource("openai"); got != SourceKeychain {
		t.Fatalf("store: %q", got)
	}
	if got := GetAPIKey("openai"); got != "sk-saved" {
		t.Fatalf("store key = %q", got)
	}
}

func TestForgetAllRemovesEveryProvider(t *testing.T) {
	f := &fakeStore{secrets: map[string]string{}, users: map[string]string{}}
	withStore(t, f)
	if err := SetAPIKey("openai", "a"); err != nil {
		t.Fatal(err)
	}
	if err := SetAPIKey("anthropic", "b"); err != nil {
		t.Fatal(err)
	}
	if got := ForgetAll(); got != len(KeyProviders) {
		t.Fatalf("removed %d, want %d", got, len(KeyProviders))
	}
	if len(f.secrets) != 0 {
		t.Fatalf("left behind: %v", f.secrets)
	}
	want := []string{"taskbud:openai:api-key.Taskbud", "taskbud:anthropic:api-key.Taskbud"}
	if !reflect.DeepEqual(f.deleted, want) {
		t.Fatalf("deleted = %v, want %v", f.deleted, want)
	}
	if !strings.Contains(Error("x").Error(), "credential store: x") {
		t.Fatal("error prefix")
	}
}
