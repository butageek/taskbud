// Package models is Taskbud's data model: the task, the inputs of the
// mutating commands, and the values they return. It is a 1:1 port of the former
// Rust `core/src/models.rs` and `core/src/error.rs`; the JSON shapes are
// contracts with the webview (`src/lib/types.ts`).
package models

import (
	"bytes"
	json "encoding/json/v2"
	"fmt"
)

// Status is a task's workflow state. The JSON spelling is what the webview
// uses; DB is what the database stores (`Status.Parse` reads it back).
type Status string

// The three states, as the webview spells them.
const (
	StatusTodo       Status = "todo"
	StatusInProgress Status = "inProgress"
	StatusDone       Status = "done"
)

// All lists every status, in order.
func (Status) All() []Status { return []Status{StatusTodo, StatusInProgress, StatusDone} }

// DB is the status as the `status` column stores it.
func (s Status) DB() string {
	if s == StatusInProgress {
		return "in_progress"
	}
	return string(s)
}

// Parse reads a status from the `status` column; anything unknown is `todo`,
// as the Rust original's `Status::parse` did.
func Parse(s string) Status {
	switch s {
	case "in_progress":
		return StatusInProgress
	case "done":
		return StatusDone
	default:
		return StatusTodo
	}
}

// UnmarshalJSON accepts exactly the three spellings, as serde refused an
// unknown variant: a typo from the webview is an error, never a silent "todo".
func (s *Status) UnmarshalJSON(data []byte) error {
	var v string
	if err := json.Unmarshal(data, &v); err != nil {
		return err
	}
	switch Status(v) {
	case StatusTodo, StatusInProgress, StatusDone:
		*s = Status(v)
		return nil
	}
	return fmt.Errorf("unknown status %q: expected one of todo, inProgress, done", v)
}

// Task is one node of the tree.
type Task struct {
	ID       string  `json:"id"`
	ParentID *string `json:"parentId"`
	Title    string  `json:"title"`
	Notes    string  `json:"notes"`
	Status   Status  `json:"status"`
	// Priority: 0 = none, 1 = low, 2 = medium, 3 = high.
	Priority int64 `json:"priority"`
	// DueDate and StartDate are `YYYY-MM-DD`.
	DueDate   *string `json:"dueDate"`
	StartDate *string `json:"startDate"`
	// EstimateMinutes is the estimated duration, if any.
	EstimateMinutes *int64  `json:"estimateMinutes"`
	OrderKey        string  `json:"orderKey"`
	CreatedAt       string  `json:"createdAt"`
	UpdatedAt       string  `json:"updatedAt"`
	CompletedAt     *string `json:"completedAt"`
}

// CreateTaskInput creates a task. A nil pointer is an absent field.
type CreateTaskInput struct {
	// ID is an optional client-generated id (lets the UI insert optimistically).
	ID              string  `json:"id"`
	ParentID        *string `json:"parentId"`
	Title           string  `json:"title"`
	Notes           *string `json:"notes"`
	Status          *Status `json:"status"`
	Priority        *int64  `json:"priority"`
	DueDate         *string `json:"dueDate"`
	StartDate       *string `json:"startDate"`
	EstimateMinutes *int64  `json:"estimateMinutes"`
	OrderKey        *string `json:"orderKey"`
	// BeforeID and AfterID place the new task next to that sibling.
	BeforeID *string `json:"beforeId"`
	AfterID  *string `json:"afterId"`
}

// UpdateTaskInput patches a task. Every field is a Patch: absent leaves the
// value alone, null clears it, a value sets it.
type UpdateTaskInput struct {
	Title           Patch[string] `json:"title"`
	Notes           Patch[string] `json:"notes"`
	Status          Patch[Status] `json:"status"`
	Priority        Patch[int64]  `json:"priority"`
	DueDate         Patch[string] `json:"dueDate"`
	StartDate       Patch[string] `json:"startDate"`
	EstimateMinutes Patch[int64]  `json:"estimateMinutes"`
}

// MoveTaskInput re-parents and/or re-positions a task.
type MoveTaskInput struct {
	ID string `json:"id"`
	// NewParentID is the new parent; nil or blank means the root level.
	NewParentID *string `json:"newParentId"`
	BeforeID    *string `json:"beforeId"`
	AfterID     *string `json:"afterId"`
}

// KeyUpdate is an ordering key that changed as a side effect (rebalance).
type KeyUpdate struct {
	ID       string `json:"id"`
	OrderKey string `json:"orderKey"`
}

// TaskResult is returned by creating and moving commands, so the UI store can
// reconcile in one round trip.
type TaskResult struct {
	Task       Task        `json:"task"`
	KeyUpdates []KeyUpdate `json:"keyUpdates"`
	// Changed holds ancestors reopened because an open task arrived under a
	// done parent.
	Changed []Task `json:"changed"`
}

// NewTaskResult makes a TaskResult with list fields the webview can fold
// without a null check.
func NewTaskResult(task Task, keyUpdates []KeyUpdate, changed []Task) TaskResult {
	if keyUpdates == nil {
		keyUpdates = []KeyUpdate{}
	}
	if changed == nil {
		changed = []Task{}
	}
	return TaskResult{Task: task, KeyUpdates: keyUpdates, Changed: changed}
}

// UpdateTaskResult is what a patch returns.
type UpdateTaskResult struct {
	Task Task `json:"task"`
	// Changed holds other tasks whose status changed as a side effect: a
	// completed parent's descendants, or ancestors that became or stopped
	// being complete.
	Changed []Task `json:"changed"`
}

// NewUpdateTaskResult makes an UpdateTaskResult with a non-nil Changed.
func NewUpdateTaskResult(task Task, changed []Task) UpdateTaskResult {
	if changed == nil {
		changed = []Task{}
	}
	return UpdateTaskResult{Task: task, Changed: changed}
}

// ValuePatch is a Patch carrying a value, as if its field had arrived with
// one: for callers that build a patch in Go rather than decode it.
func ValuePatch[T any](v T) Patch[T] { return Patch[T]{set: true, value: v} }

// NullPatch is a Patch that clears its field, as if it had arrived as null.
func NullPatch[T any]() Patch[T] { return Patch[T]{set: true, null: true} }

// Patch is a field of a patch document that tells three cases apart: absent
// (leave the value alone), present and null (clear it), and present with a
// value (set it). It takes the place of the Rust original's
// `Option<Option<T>>` with serde's `double_option`.
type Patch[T any] struct {
	set   bool
	null  bool
	value T
}

// UnmarshalJSON is called only when the field is present: an absent field
// keeps the zero Patch.
func (p *Patch[T]) UnmarshalJSON(data []byte) error {
	p.set = true
	if bytes.Equal(bytes.TrimSpace(data), []byte("null")) {
		p.null = true
		var zero T
		p.value = zero
		return nil
	}
	return json.Unmarshal(data, &p.value)
}

// IsSet reports whether the field was present in the document.
func (p Patch[T]) IsSet() bool { return p.set }

// IsNull reports whether the field was present and null.
func (p Patch[T]) IsNull() bool { return p.set && p.null }

// Get returns the value and whether there is one (the field is present and not
// null).
func (p Patch[T]) Get() (T, bool) {
	var zero T
	if !p.set || p.null {
		return zero, false
	}
	return p.value, true
}

// OrZero returns the value, or T's zero value when the field is absent or null.
// It is the Rust `Option<Option<T>>::unwrap_or_default`.
func (p Patch[T]) OrZero() T {
	v, _ := p.Get()
	return v
}

// ValidationError is a rejected input (the Rust `CoreError::Validation`).
type ValidationError struct{ Msg string }

func (e *ValidationError) Error() string { return e.Msg }

// NotFoundError reports a task that does not exist (`CoreError::TaskNotFound`).
type NotFoundError struct{ ID string }

func (e *NotFoundError) Error() string { return fmt.Sprintf("task %s not found", e.ID) }
