package app

import (
	"context"
	"fmt"
	"strings"

	"github.com/butageek/taskbud/internal/hotkey"
	"github.com/butageek/taskbud/internal/llm"
	"github.com/butageek/taskbud/internal/models"
	"github.com/butageek/taskbud/internal/secret"
	"github.com/butageek/taskbud/internal/settings"
	"github.com/butageek/taskbud/internal/update"
)

// Service is the service the webview calls as `Api.*` — one method per entry
// of src/lib/api.ts, in the order there. mygo runs every call on a goroutine
// of its own, so the LLM calls, which block on HTTP, need no thread of their
// own; a method's context ends when the calling page navigates away.
//
// Only the methods meant for the page are exported: mygo exposes them all.
type Service struct {
	app *App
}

// NewService makes the page's service over an open app. mygo.BindAs("Api", …)
// is what makes the page see it.
func NewService(a *App) *Service { return &Service{app: a} }

// ------------------------------------------------------------------- tasks

// ListTasks returns every task, archived ones included when asked.
func (s *Service) ListTasks(_ context.Context, includeArchived *bool) ([]models.Task, error) {
	return s.app.DB.ListTasks(includeArchived != nil && *includeArchived)
}

// CreateTask inserts a task, placing it by its anchors or its client key.
func (s *Service) CreateTask(_ context.Context, input models.CreateTaskInput) (models.TaskResult, error) {
	result, err := s.app.DB.CreateTask(input)
	if err != nil {
		return models.TaskResult{}, err
	}
	return *result, nil
}

// UpdateTask applies a patch: an absent field stays, null clears, a value sets.
func (s *Service) UpdateTask(_ context.Context, id string, patch models.UpdateTaskInput) (models.UpdateTaskResult, error) {
	result, err := s.app.DB.UpdateTask(id, patch)
	if err != nil {
		return models.UpdateTaskResult{}, err
	}
	return *result, nil
}

// DeleteTask removes a task and returns every id that went away (the task
// and its descendants).
func (s *Service) DeleteTask(_ context.Context, id string) ([]string, error) {
	return s.app.DB.DeleteTask(id)
}

// MoveTask re-parents and/or re-positions a task.
func (s *Service) MoveTask(_ context.Context, input models.MoveTaskInput) (models.TaskResult, error) {
	result, err := s.app.DB.MoveTask(input)
	if err != nil {
		return models.TaskResult{}, err
	}
	return *result, nil
}

// SearchTasks finds tasks by words and prefixes in their title and notes.
func (s *Service) SearchTasks(_ context.Context, query string, limit *int) ([]models.Task, error) {
	n := 50
	if limit != nil {
		n = *limit
	}
	return s.app.DB.Search(query, n)
}

// ---------------------------------------------------------------- settings

// GetSettings is the settings as last loaded or saved.
func (s *Service) GetSettings(_ context.Context) (settings.Settings, error) {
	return s.app.Settings(), nil
}

// SaveSettings validates and persists the settings, re-registering the
// quick-capture hotkey when it changed. The hotkey in effect never ends up
// unregistered by a failed save: it is restored when the file cannot be
// written.
func (s *Service) SaveSettings(_ context.Context, in settings.Settings) (settings.Settings, error) {
	in.LLM.Normalize()
	if !settings.ValidTheme(in.Theme) {
		in.Theme = "system"
	}
	accel, err := hotkey.Normalize(in.Hotkey)
	if err != nil {
		return settings.Settings{}, &models.ValidationError{
			Msg: fmt.Sprintf("invalid shortcut %q — %v; use accelerator syntax, e.g. Alt+Q, Ctrl+Shift+Space", in.Hotkey, err),
		}
	}
	in.Hotkey = accel

	// Hold the settings lock across hotkey re-registration and file
	// persistence so concurrent saves cannot race on settings.json.tmp or
	// leave memory out of sync with disk.
	s.app.mu.Lock()
	defer s.app.mu.Unlock()
	prev := s.app.settings.Hotkey
	if prev != in.Hotkey {
		if err := setHotkey(s.app.Hotkeys, prev, in.Hotkey); err != nil {
			return settings.Settings{}, err
		}
	}
	if err := in.Save(s.app.SettingsPath); err != nil {
		if prev != in.Hotkey {
			_ = setHotkey(s.app.Hotkeys, in.Hotkey, prev)
		}
		return settings.Settings{}, err
	}
	s.app.settings = in
	return in, nil
}

// setHotkey replaces the registered accelerator with next. When next cannot
// be registered, prev (if any) is restored, so a rejected change leaves the
// working hotkey in place.
func setHotkey(reg HotkeyRegister, prev, next string) error {
	if reg == nil {
		return nil
	}
	reg.UnregisterAll()
	if err := reg.Register(next); err != nil {
		if prev != "" {
			_ = reg.Register(prev)
		}
		return &models.ValidationError{Msg: fmt.Sprintf("could not register shortcut %q: %v", next, err)}
	}
	return nil
}

// LlmPresets lists the providers the settings dialog offers.
func (s *Service) LlmPresets(_ context.Context) ([]llm.Config, error) { return llm.Presets(), nil }

// APIKeyStatus says whether a provider has a key, and where from.
type APIKeyStatus struct {
	Configured bool `json:"configured"`
	// Source is `keychain`, `env` or `none`.
	Source  string `json:"source"`
	IsLocal bool   `json:"isLocal"`
}

// APIKeyStatus reports the key of a provider — the configured one unless
// another is named — as the settings dialog shows it.
func (s *Service) APIKeyStatus(_ context.Context, provider *string) (APIKeyStatus, error) {
	saved := s.app.Settings()
	source := secret.APIKeySource(s.provider(provider, saved.LLM.Provider))
	return APIKeyStatus{Configured: source != secret.SourceNone, Source: source, IsLocal: saved.LLM.IsLocal()}, nil
}

// SetAPIKey saves a key for a provider — the configured one unless another
// is named — in the OS credential store; a blank key removes it.
func (s *Service) SetAPIKey(_ context.Context, key string, provider *string) error {
	return secret.SetAPIKey(s.provider(provider, s.app.Settings().LLM.Provider), key)
}

// ClearAPIKey removes the saved key of a provider.
func (s *Service) ClearAPIKey(_ context.Context, provider *string) error {
	return secret.DeleteAPIKey(s.provider(provider, s.app.Settings().LLM.Provider))
}

// provider names the provider a request is about: the one it asks for, else
// the configured one.
func (s *Service) provider(asked *string, configured string) string {
	if asked != nil {
		if p := strings.TrimSpace(*asked); p != "" {
			return p
		}
	}
	return configured
}

// --------------------------------------------------------------------- ai

// TestLlm is the connectivity check. Pass unsaved config and apiKey to test
// from the settings dialog before saving; the answer is the model's.
func (s *Service) TestLlm(ctx context.Context, config *llm.Config, apiKey *string) (string, error) {
	client, err := s.llmClient(config, apiKey)
	if err != nil {
		return "", err
	}
	if client.Config().Model == "" {
		return "", &models.ValidationError{Msg: "model is required"}
	}
	return client.Ping(ctx)
}

// ListModels returns the model ids the endpoint offers. Pass unsaved config
// and apiKey to list them from the settings dialog before saving.
func (s *Service) ListModels(ctx context.Context, config *llm.Config, apiKey *string) ([]string, error) {
	client, err := s.llmClient(config, apiKey)
	if err != nil {
		return nil, err
	}
	return client.ListModels(ctx)
}

// llmClient builds the client for a settings-dialog request: the unsaved
// config and key when given, else the saved ones; a local server gets no key.
func (s *Service) llmClient(config *llm.Config, apiKey *string) (*llm.Client, error) {
	cfg := s.app.Settings().LLM
	if config != nil {
		cfg = *config
	}
	// Normalise before deciding whether this is a loopback server, or a
	// base URL with stray whitespace could forward a cloud key to localhost.
	cfg.Normalize()
	if cfg.BaseURL == "" {
		return nil, &models.ValidationError{Msg: "base URL is required"}
	}
	var key string
	switch {
	case apiKey != nil && strings.TrimSpace(*apiKey) != "":
		key = *apiKey
	case cfg.IsLocal():
		key = ""
	default:
		key = secret.GetAPIKey(cfg.Provider)
	}
	return llm.New(cfg, key), nil
}

// ---------------------------------------------------------------- updates

// GetUpdateState is where the in-app updater stands.
func (s *Service) GetUpdateState(_ context.Context) (update.View, error) {
	return s.app.Updater.View(), nil
}

// CheckForUpdates starts a check; the answer arrives as a `taskbud:update`
// event, so the call returns at once.
func (s *Service) CheckForUpdates(_ context.Context) error {
	s.app.Updater.CheckInBackground()
	return nil
}

// InstallUpdate runs the official installer, which stops and relaunches
// Taskbud; it returns an error only when the installer could not be started.
func (s *Service) InstallUpdate(_ context.Context) error {
	return s.app.Updater.Install()
}
