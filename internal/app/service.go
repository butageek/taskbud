package app

import (
	"context"
	"fmt"
	"log"

	"github.com/butageek/taskbud/internal/hotkey"
	"github.com/butageek/taskbud/internal/models"
	"github.com/butageek/taskbud/internal/settings"
	"github.com/butageek/taskbud/internal/update"
)

// Service is the service the webview calls as `Api.*` — one method per entry
// of src/lib/api.ts, in the order there. mygo runs every call on a goroutine
// of its own; a method's context ends when the calling page navigates away.
//
// Only the methods meant for the page are exported: mygo exposes them all.
type Service struct {
	app *App
	// openTask is wired by the shell in Run; nil in unit tests that only
	// exercise the database methods.
	openTask func(id string)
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
// Every page hears about it, so the quick-capture window's tasks appear in
// the main window's store at once.
func (s *Service) CreateTask(_ context.Context, input models.CreateTaskInput) (models.TaskResult, error) {
	result, err := s.app.DB.CreateTask(input)
	if err != nil {
		return models.TaskResult{}, err
	}
	if err := TaskCreated.Broadcast(*result); err != nil {
		log.Printf("taskbud:task-created event: %v", err)
	}
	return *result, nil
}

// OpenTask brings the main window forward and opens the task, used by the
// standalone quick-capture panel after it adds one.
func (s *Service) OpenTask(_ context.Context, id string) error {
	if s.openTask != nil {
		s.openTask(id)
	}
	return nil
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

	// Serialize saves (hotkey re-registration + file persistence) so
	// concurrent saves cannot race on settings.json.tmp or leave memory out
	// of sync with disk. Readers never take this lock: Settings() loads an
	// atomic, so a save blocked registering the hotkey on the main thread
	// cannot deadlock a main-thread Settings() call.
	s.app.saveMu.Lock()
	defer s.app.saveMu.Unlock()
	prev := s.app.Settings().Hotkey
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
	s.app.storeSettings(in)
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
