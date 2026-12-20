// Package db is Taskbud's SQLite persistence: all queries live here so the
// webview never touches SQL, using the pure-Go SQLite driver
// (modernc.org/sqlite, no cgo).
//
// Schema notes
//   - `order_key` is a fractional-indexing key (see internal/ordering); BINARY
//     collation makes `ORDER BY order_key` correct.
//   - `tasks_fts` is an FTS5 external-content index kept in sync by triggers. If
//     the bundled SQLite lacks FTS5 we degrade gracefully to `LIKE` search.
package db

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"log"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	_ "modernc.org/sqlite"

	"github.com/butageek/taskbud/internal/models"
	"github.com/butageek/taskbud/internal/ordering"
)

const cols = "id, parent_id, title, notes, status, priority, due_date, start_date, estimate_minutes, order_key, created_at, updated_at, completed_at"
const tCols = "t.id, t.parent_id, t.title, t.notes, t.status, t.priority, t.due_date, t.start_date, t.estimate_minutes, t.order_key, t.created_at, t.updated_at, t.completed_at"

// The schema is what every released version has shipped: `CREATE TABLE IF NOT
// EXISTS` keeps an existing database untouched.
var schema = []string{
	`CREATE TABLE IF NOT EXISTS tasks (
    id               TEXT PRIMARY KEY,
    parent_id        TEXT REFERENCES tasks(id) ON DELETE CASCADE,
    title            TEXT NOT NULL,
    notes            TEXT NOT NULL DEFAULT '',
    status           TEXT NOT NULL DEFAULT 'todo',
    priority         INTEGER NOT NULL DEFAULT 0,
    due_date         TEXT,
    start_date       TEXT,
    estimate_minutes INTEGER,
    order_key        TEXT NOT NULL,
    created_at       TEXT NOT NULL,
    updated_at       TEXT NOT NULL,
    completed_at     TEXT,
    archived         INTEGER NOT NULL DEFAULT 0
)`,
	`CREATE INDEX IF NOT EXISTS idx_tasks_parent ON tasks(parent_id, order_key)`,
	`CREATE INDEX IF NOT EXISTS idx_tasks_status  ON tasks(status)`,
	`CREATE INDEX IF NOT EXISTS idx_tasks_due     ON tasks(due_date)`,
}

// fts is applied in order and stops at the first statement that fails: the
// index is all or nothing, and a table without its triggers would go stale.
var fts = []string{
	`CREATE VIRTUAL TABLE IF NOT EXISTS tasks_fts USING fts5(
    title, notes,
    content = 'tasks',
    content_rowid = 'rowid',
    tokenize = 'porter unicode61'
)`,
	`CREATE TRIGGER IF NOT EXISTS tasks_fts_ai AFTER INSERT ON tasks BEGIN
    INSERT INTO tasks_fts(rowid, title, notes) VALUES (new.rowid, new.title, new.notes);
END`,
	`CREATE TRIGGER IF NOT EXISTS tasks_fts_ad AFTER DELETE ON tasks BEGIN
    INSERT INTO tasks_fts(tasks_fts, rowid, title, notes) VALUES ('delete', old.rowid, old.title, old.notes);
END`,
	`CREATE TRIGGER IF NOT EXISTS tasks_fts_au AFTER UPDATE OF title, notes ON tasks BEGIN
    INSERT INTO tasks_fts(tasks_fts, rowid, title, notes) VALUES ('delete', old.rowid, old.title, old.notes);
    INSERT INTO tasks_fts(rowid, title, notes) VALUES (new.rowid, new.title, new.notes);
END`,
}

// pragmasQuery applies connection-level pragmas on the DSN so they hold for
// every connection the pool may ever open: WAL, a relaxed sync, a busy
// timeout, and referential integrity (for cascade deletes).
const pragmasQuery = "_pragma=busy_timeout(5000)&_pragma=journal_mode(WAL)&_pragma=synchronous(NORMAL)&_pragma=foreign_keys(ON)"

// dsnFor turns a filesystem path or `:memory:` into a SQLite URI DSN so paths
// containing `#`, `?` or `%` are not misparsed as URI delimiters. OmitHost
// keeps Go's net/url from inserting `//` before a Windows drive letter
// (`file://C:/...`), which SQLite would reject as an invalid URI authority.
func dsnFor(path string) string {
	if path == ":memory:" {
		return ":memory:?" + pragmasQuery
	}
	return (&url.URL{Scheme: "file", OmitHost: true, Path: filepath.ToSlash(path), RawQuery: pragmasQuery}).String()
}

// DB is an open database. Safe for concurrent use: one connection serves every
// caller in turn, and a transaction's statements all run on the connection
// that began it.
type DB struct {
	store *sql.DB
	fts   bool
}

// Open opens, creating if needed, the database at path.
func Open(path string) (*DB, error) {
	if dir := filepath.Dir(path); dir != "" {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return nil, err
		}
	}
	return open(path)
}

// OpenMemory opens a private in-memory database (tests).
func OpenMemory() (*DB, error) { return open(":memory:") }

func open(path string) (*DB, error) {
	store, err := sql.Open("sqlite", dsnFor(path))
	if err != nil {
		return nil, err
	}
	store.SetMaxOpenConns(1)
	store.SetMaxIdleConns(1)
	store.SetConnMaxLifetime(0)
	d := &DB{store: store}
	for _, stmt := range schema {
		if _, err := store.ExecContext(ctxBG, stmt); err != nil {
			_ = store.Close()
			return nil, err
		}
	}
	d.fts = true
	for _, stmt := range fts {
		if _, err := store.ExecContext(ctxBG, stmt); err != nil {
			log.Printf("FTS5 unavailable (%v); falling back to LIKE search", err)
			d.fts = false
			break
		}
	}
	return d, nil
}

// Close closes the database.
func (d *DB) Close() error { return d.store.Close() }

// FTSEnabled reports whether full-text search is available.
func (d *DB) FTSEnabled() bool { return d.fts }

// ------------------------------------------------------------------ queries

// ListTasks returns every task, the archived ones too when asked, ordered as
// the list views show them.
func (d *DB) ListTasks(includeArchived bool) ([]models.Task, error) {
	rows, err := d.store.QueryContext(ctxBG,
		"SELECT "+cols+" FROM tasks WHERE (?1 OR archived = 0) ORDER BY parent_id, order_key", includeArchived)
	if err != nil {
		return nil, err
	}
	return collectTasks(rows)
}

// GetTask returns one task.
func (d *DB) GetTask(id string) (*models.Task, error) { return get(d.store, id) }

// DescendantIDs returns every id that would be removed with the task: itself
// and all its descendants.
func (d *DB) DescendantIDs(id string) ([]string, error) { return descendants(d.store, id) }

// Search finds tasks by words and prefixes in their title and notes.
func (d *DB) Search(query string, limit int) ([]models.Task, error) {
	q := strings.TrimSpace(query)
	if q == "" {
		return []models.Task{}, nil
	}
	if d.fts {
		var terms []string
		for _, term := range strings.Fields(q) {
			terms = append(terms, `"`+strings.ReplaceAll(term, `"`, `""`)+`"*`)
		}
		// JOIN (not `rowid IN (SELECT ... ORDER BY rank)`) so SQLite preserves
		// FTS5 relevance ordering before applying LIMIT.
		const queryFTS = "SELECT " + tCols + " FROM tasks t JOIN tasks_fts ON tasks_fts.rowid = t.rowid" +
			" WHERE t.archived = 0 AND tasks_fts MATCH ?1 ORDER BY tasks_fts.rank LIMIT ?2"
		tasks, err := func() ([]models.Task, error) {
			rows, err := d.store.QueryContext(ctxBG, queryFTS, strings.Join(terms, " "), limit)
			if err != nil {
				return nil, err
			}
			return collectTasks(rows)
		}()
		if err == nil {
			return tasks, nil
		}
		log.Printf("FTS query %q failed; falling back to LIKE: %v", q, err)
	}
	pattern := "%" + strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`).Replace(q) + "%"
	const queryLike = "SELECT " + cols + " FROM tasks WHERE archived = 0 AND (title LIKE ?1 ESCAPE '\\' OR notes LIKE ?1 ESCAPE '\\') LIMIT ?2"
	rows, err := d.store.QueryContext(ctxBG, queryLike, pattern, limit)
	if err != nil {
		return nil, err
	}
	return collectTasks(rows)
}

// ---------------------------------------------------------------- mutations

// CreateTask inserts a task, placing it by its anchors or its client key.
func (d *DB) CreateTask(input models.CreateTaskInput) (*models.TaskResult, error) {
	title, err := validateTitle(input.Title)
	if err != nil {
		return nil, err
	}
	parentID := blankToNone(input.ParentID)
	priority, err := validatePriority(deref(input.Priority, 0))
	if err != nil {
		return nil, err
	}
	dueDate, err := validateDate(blankToNone(input.DueDate))
	if err != nil {
		return nil, err
	}
	startDate, err := validateDate(blankToNone(input.StartDate))
	if err != nil {
		return nil, err
	}
	estimate, err := validateEstimate(input.EstimateMinutes)
	if err != nil {
		return nil, err
	}
	// An optional client-generated id (lets the UI insert optimistically).
	id := blankToNone(&input.ID)
	if id == nil {
		generated := uuid.NewString()
		id = &generated
	}
	now := nowISO()
	status := models.StatusTodo
	if input.Status != nil {
		status = *input.Status
	}
	task := models.Task{
		ID:              *id,
		ParentID:        parentID,
		Title:           title,
		Status:          status,
		Priority:        priority,
		DueDate:         dueDate,
		StartDate:       startDate,
		EstimateMinutes: estimate,
		CreatedAt:       now,
		UpdatedAt:       now,
	}
	if input.Notes != nil {
		task.Notes = *input.Notes
	}
	if status == models.StatusDone {
		task.CompletedAt = &now
	}

	tx, err := d.store.BeginTx(ctxBG, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()

	if parentID != nil {
		parent, err := get(tx, *parentID)
		if err != nil {
			return nil, err
		}
		if err := validateParent(parent); err != nil {
			return nil, err
		}
		if err := validateSubtaskDates(&task, parent); err != nil {
			return nil, err
		}
	}
	var exists int
	switch err := tx.QueryRowContext(ctxBG, "SELECT 1 FROM tasks WHERE id = ?1", task.ID).Scan(&exists); {
	case err == nil:
		return nil, &models.ValidationError{Msg: fmt.Sprintf("task id %s already exists", task.ID)}
	case !errors.Is(err, sql.ErrNoRows):
		return nil, err
	}
	keyUpdates := []models.KeyUpdate{}
	orderKey, err := resolveKey(tx, parentID, nil, input.AfterID, input.BeforeID, input.OrderKey, &keyUpdates)
	if err != nil {
		return nil, err
	}
	task.OrderKey = orderKey
	_, err = tx.ExecContext(ctxBG, `INSERT INTO tasks (id, parent_id, title, notes, status, priority, due_date, start_date, estimate_minutes, order_key, created_at, updated_at, completed_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)`,
		task.ID, task.ParentID, task.Title, task.Notes, task.Status.DB(), task.Priority,
		task.DueDate, task.StartDate, task.EstimateMinutes, task.OrderKey, task.CreatedAt, task.UpdatedAt, task.CompletedAt)
	if err != nil {
		return nil, err
	}
	// An open task under a completed parent means the parent is no longer
	// complete; reopen it (and its ancestors) just like unchecking would.
	changed := []models.Task{}
	if task.Status != models.StatusDone {
		if err := reopenAncestors(tx, &task, now, &changed); err != nil {
			return nil, err
		}
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	result := models.NewTaskResult(task, keyUpdates, changed)
	return &result, nil
}

// UpdateTask applies a patch: an absent field stays, null clears, a value sets.
func (d *DB) UpdateTask(id string, input models.UpdateTaskInput) (*models.UpdateTaskResult, error) {
	tx, err := d.store.BeginTx(ctxBG, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()

	task, err := get(tx, id)
	if err != nil {
		return nil, err
	}
	now := nowISO()
	prevStatus := task.Status

	if input.Title.IsSet() {
		if task.Title, err = validateTitle(input.Title.OrZero()); err != nil {
			return nil, err
		}
	}
	if input.Notes.IsSet() {
		task.Notes = input.Notes.OrZero()
	}
	if input.Status.IsSet() {
		next, ok := input.Status.Get()
		if !ok || next == "" {
			next = models.StatusTodo
		}
		switch {
		case next != task.Status:
			task.CompletedAt = nil
			if next == models.StatusDone {
				task.CompletedAt = &now
			}
		case next == models.StatusDone && task.CompletedAt == nil:
			task.CompletedAt = &now
		}
		task.Status = next
	}
	if input.Priority.IsSet() {
		if task.Priority, err = validatePriority(input.Priority.OrZero()); err != nil {
			return nil, err
		}
	}
	if input.DueDate.IsSet() {
		if task.DueDate, err = validateDate(patchString(input.DueDate)); err != nil {
			return nil, err
		}
	}
	if input.StartDate.IsSet() {
		if task.StartDate, err = validateDate(patchString(input.StartDate)); err != nil {
			return nil, err
		}
	}
	if input.EstimateMinutes.IsSet() {
		if task.EstimateMinutes, err = validateEstimate(patchInt64(input.EstimateMinutes)); err != nil {
			return nil, err
		}
	}
	if input.DueDate.IsSet() || input.StartDate.IsSet() {
		if task.ParentID != nil {
			parent, err := get(tx, *task.ParentID)
			if err != nil {
				return nil, err
			}
			if err := validateSubtaskDates(task, parent); err != nil {
				return nil, err
			}
		}
		kids, err := childTasks(tx, task.ID)
		if err != nil {
			return nil, err
		}
		for i := range kids {
			if err := validateSubtaskDates(&kids[i], task); err != nil {
				return nil, err
			}
		}
	}
	task.UpdatedAt = now

	_, err = tx.ExecContext(ctxBG, `UPDATE tasks SET title = ?1, notes = ?2, status = ?3, priority = ?4, due_date = ?5, start_date = ?6, estimate_minutes = ?7, updated_at = ?8, completed_at = ?9 WHERE id = ?10`,
		task.Title, task.Notes, task.Status.DB(), task.Priority, task.DueDate, task.StartDate,
		task.EstimateMinutes, task.UpdatedAt, task.CompletedAt, task.ID)
	if err != nil {
		return nil, err
	}

	// Completion is a tree operation, not a row operation: checking a parent
	// completes its subtree, and leaving a task open reopens completed
	// ancestors. Finishing the last child deliberately leaves the parent open:
	// parents are completed explicitly, not inferred from their children.
	changed := []models.Task{}
	if task.Status != prevStatus {
		switch {
		case task.Status == models.StatusDone:
			if err := cascadeDone(tx, task, now, &changed); err != nil {
				return nil, err
			}
		case prevStatus == models.StatusDone:
			if err := reopenAncestors(tx, task, now, &changed); err != nil {
				return nil, err
			}
		}
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	result := models.NewUpdateTaskResult(*task, changed)
	return &result, nil
}

// DeleteTask removes a task and its whole subtree, returning every id that
// went away (the foreign key cascades the deletes).
func (d *DB) DeleteTask(id string) ([]string, error) {
	tx, err := d.store.BeginTx(ctxBG, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()

	ids, err := descendants(tx, id)
	if err != nil {
		return nil, err
	}
	res, err := tx.ExecContext(ctxBG, "DELETE FROM tasks WHERE id = ?1", id)
	if err != nil {
		return nil, err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return nil, &models.NotFoundError{ID: id}
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return ids, nil
}

// MoveTask re-parents and/or re-positions a task.
func (d *DB) MoveTask(input models.MoveTaskInput) (*models.TaskResult, error) {
	tx, err := d.store.BeginTx(ctxBG, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()

	task, err := get(tx, input.ID)
	if err != nil {
		return nil, err
	}
	newParent := blankToNone(input.NewParentID)
	if newParent != nil {
		parent, err := get(tx, *newParent)
		if err != nil {
			return nil, err
		}
		under, err := isDescendant(tx, input.ID, *newParent)
		if err != nil {
			return nil, err
		}
		if under {
			return nil, &models.ValidationError{Msg: "cannot move a task under one of its own subtasks"}
		}
		if err := validateParent(parent); err != nil {
			return nil, err
		}
		hasKids, err := hasChildren(tx, input.ID)
		if err != nil {
			return nil, err
		}
		if hasKids {
			return nil, &models.ValidationError{Msg: "a task with subtasks cannot be moved under another task"}
		}
		if err := validateSubtaskDates(task, parent); err != nil {
			return nil, err
		}
	}
	keyUpdates := []models.KeyUpdate{}
	orderKey, err := resolveKey(tx, newParent, &input.ID, input.AfterID, input.BeforeID, nil, &keyUpdates)
	if err != nil {
		return nil, err
	}
	task.ParentID = newParent
	task.OrderKey = orderKey
	now := nowISO()
	task.UpdatedAt = now
	_, err = tx.ExecContext(ctxBG, "UPDATE tasks SET parent_id = ?1, order_key = ?2, updated_at = ?3 WHERE id = ?4",
		task.ParentID, task.OrderKey, task.UpdatedAt, task.ID)
	if err != nil {
		return nil, err
	}
	// Moving an open task under a completed parent reopens it, like adding
	// one there does.
	changed := []models.Task{}
	if task.Status != models.StatusDone {
		if err := reopenAncestors(tx, task, now, &changed); err != nil {
			return nil, err
		}
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	result := models.NewTaskResult(*task, keyUpdates, changed)
	return &result, nil
}

// Rebalance renumbers a sibling list evenly (maintenance; also triggered
// automatically when a key would grow too long).
func (d *DB) Rebalance(parentID *string) ([]models.KeyUpdate, error) {
	tx, err := d.store.BeginTx(ctxBG, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()

	updates, err := rebalance(tx, parentID)
	if err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return updates, nil
}

// -------------------------------------------------------------------- helpers

var ctxBG = context.Background()

// q is what the helpers run on: the pool outside a transaction, the
// transaction inside one.
type q interface {
	ExecContext(ctx context.Context, query string, args ...any) (sql.Result, error)
	QueryContext(ctx context.Context, query string, args ...any) (*sql.Rows, error)
	QueryRowContext(ctx context.Context, query string, args ...any) *sql.Row
}

// scanner is a *sql.Row or a *sql.Rows.
type scanner interface{ Scan(dest ...any) error }

func get(c q, id string) (*models.Task, error) {
	var t models.Task
	if err := scanTask(c.QueryRowContext(ctxBG, "SELECT "+cols+" FROM tasks WHERE id = ?1", id), &t); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, &models.NotFoundError{ID: id}
		}
		return nil, err
	}
	return &t, nil
}

func collectTasks(rows *sql.Rows) ([]models.Task, error) {
	defer rows.Close()
	tasks := []models.Task{}
	for rows.Next() {
		var t models.Task
		if err := scanTask(rows, &t); err != nil {
			return nil, err
		}
		tasks = append(tasks, t)
	}
	return tasks, rows.Err()
}

func scanTask(s scanner, t *models.Task) error {
	var status string
	if err := s.Scan(&t.ID, &t.ParentID, &t.Title, &t.Notes, &status, &t.Priority, &t.DueDate,
		&t.StartDate, &t.EstimateMinutes, &t.OrderKey, &t.CreatedAt, &t.UpdatedAt, &t.CompletedAt); err != nil {
		return err
	}
	t.Status = models.Parse(status)
	return nil
}

// nowISO is the timestamp format every release has stored.
func nowISO() string { return time.Now().UTC().Format("2006-01-02T15:04:05.000Z07:00") }

func blankToNone(s *string) *string {
	if s == nil || strings.TrimSpace(*s) == "" {
		return nil
	}
	return s
}

func deref[T any](p *T, fallback T) T {
	if p == nil {
		return fallback
	}
	return *p
}

// patchString and patchInt64 turn a present-and-null patch into a nil
// pointer, which is how "cleared" reaches the validators.
func patchString(p models.Patch[string]) *string {
	if v, ok := p.Get(); ok {
		return &v
	}
	return nil
}

func patchInt64(p models.Patch[int64]) *int64 {
	if v, ok := p.Get(); ok {
		return &v
	}
	return nil
}

func validateTitle(raw string) (string, error) {
	t := strings.TrimSpace(raw)
	if t == "" {
		return "", &models.ValidationError{Msg: "title must not be empty"}
	}
	if utf8.RuneCountInString(t) > 500 {
		return "", &models.ValidationError{Msg: "title is too long (500 chars max)"}
	}
	return t, nil
}

func validatePriority(p int64) (int64, error) {
	if p < 0 || p > 3 {
		return 0, &models.ValidationError{Msg: fmt.Sprintf("priority must be 0..3, got %d", p)}
	}
	return p, nil
}

func validateEstimate(e *int64) (*int64, error) {
	if e != nil && (*e < 0 || *e > 60*24*30) {
		return nil, &models.ValidationError{Msg: "estimate out of range"}
	}
	return e, nil
}

func validateDate(d *string) (*string, error) {
	if d == nil {
		return nil, nil
	}
	s := strings.TrimSpace(*d)
	if s == "" {
		return nil, nil
	}
	parsed, ok := parseDate(s)
	if !ok {
		return nil, &models.ValidationError{Msg: fmt.Sprintf("invalid date %q, expected YYYY-MM-DD", s)}
	}
	return &parsed, nil
}

// validateParent rejects using a subtask as a parent: the tree has at most
// one subtask level.
func validateParent(parent *models.Task) error {
	if parent.ParentID != nil {
		return &models.ValidationError{Msg: "subtask cannot have subtasks"}
	}
	return nil
}

// validateSubtaskDates enforces that a subtask starts no earlier than its
// parent and is due no later than its parent. Missing dates impose no bound.
func validateSubtaskDates(child, parent *models.Task) error {
	if child.StartDate != nil && parent.StartDate != nil && compareDates(*child.StartDate, *parent.StartDate) < 0 {
		return &models.ValidationError{Msg: "subtask start date cannot be before parent start date"}
	}
	if child.DueDate != nil && parent.DueDate != nil && compareDates(*child.DueDate, *parent.DueDate) > 0 {
		return &models.ValidationError{Msg: "subtask due date cannot be after parent due date"}
	}
	return nil
}

func childTasks(c q, parentID string) ([]models.Task, error) {
	rows, err := c.QueryContext(ctxBG, "SELECT "+cols+" FROM tasks WHERE parent_id = ?1 ORDER BY order_key", parentID)
	if err != nil {
		return nil, err
	}
	return collectTasks(rows)
}

func hasChildren(c q, id string) (bool, error) {
	var n int
	if err := c.QueryRowContext(ctxBG, "SELECT COUNT(1) FROM tasks WHERE parent_id = ?1", id).Scan(&n); err != nil {
		return false, err
	}
	return n > 0, nil
}

type sibling struct{ id, key string }

func siblings(c q, parentID *string) ([]sibling, error) {
	rows, err := c.QueryContext(ctxBG, "SELECT id, order_key FROM tasks WHERE parent_id IS ?1 ORDER BY order_key", parentID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []sibling
	for rows.Next() {
		var s sibling
		if err := rows.Scan(&s.id, &s.key); err != nil {
			return nil, err
		}
		out = append(out, s)
	}
	return out, rows.Err()
}

func descendants(c q, id string) ([]string, error) {
	rows, err := c.QueryContext(ctxBG,
		"WITH RECURSIVE sub(id) AS (SELECT ?1 UNION ALL SELECT t.id FROM tasks t JOIN sub s ON t.parent_id = s.id) SELECT id FROM sub", id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	ids := []string{}
	for rows.Next() {
		var v string
		if err := rows.Scan(&v); err != nil {
			return nil, err
		}
		ids = append(ids, v)
	}
	return ids, rows.Err()
}

// setStatus sets one row's status, keeping completed_at stable for an
// already-done task. It reports whether anything was written.
func setStatus(c q, task *models.Task, status models.Status, now string) (bool, error) {
	if task.Status == status {
		if status != models.StatusDone || task.CompletedAt != nil {
			return false, nil
		}
	} else {
		task.Status = status
		task.CompletedAt = nil
		if status == models.StatusDone {
			task.CompletedAt = &now
		}
	}
	task.UpdatedAt = now
	_, err := c.ExecContext(ctxBG, "UPDATE tasks SET status = ?1, completed_at = ?2, updated_at = ?3 WHERE id = ?4",
		task.Status.DB(), task.CompletedAt, task.UpdatedAt, task.ID)
	return true, err
}

// cascadeDone completes a task's whole subtree: checking a parent must not
// leave stale, unchecked grandchildren behind.
func cascadeDone(c q, task *models.Task, now string, changed *[]models.Task) error {
	ids, err := descendants(c, task.ID)
	if err != nil {
		return err
	}
	for _, id := range ids {
		if id == task.ID {
			continue
		}
		child, err := get(c, id)
		if err != nil {
			return err
		}
		if wrote, err := setStatus(c, child, models.StatusDone, now); err != nil {
			return err
		} else if wrote {
			*changed = append(*changed, *child)
		}
	}
	return nil
}

// reopenAncestors reopens completed ancestors when one of their tasks is open
// again, so a done task never keeps an open subtask.
func reopenAncestors(c q, task *models.Task, now string, changed *[]models.Task) error {
	parentID := task.ParentID
	for parentID != nil {
		parent, err := get(c, *parentID)
		if err != nil {
			return err
		}
		if parent.Status != models.StatusDone {
			break
		}
		if _, err := setStatus(c, parent, models.StatusTodo, now); err != nil {
			return err
		}
		*changed = append(*changed, *parent)
		parentID = parent.ParentID
	}
	return nil
}

// isDescendant reports whether candidate is the task `ancestor` itself or
// lives under it, walking up with a guard against a cycle in a corrupted tree.
func isDescendant(c q, ancestor, candidate string) (bool, error) {
	cur := candidate
	for guard := 0; ; guard++ {
		if cur == ancestor {
			return true, nil
		}
		if guard > 10_000 {
			return false, &models.ValidationError{Msg: "task tree contains a cycle"}
		}
		var next *string
		err := c.QueryRowContext(ctxBG, "SELECT parent_id FROM tasks WHERE id = ?1", cur).Scan(&next)
		if errors.Is(err, sql.ErrNoRows) {
			return false, nil
		} else if err != nil {
			return false, err
		}
		if next == nil {
			return false, nil
		}
		cur = *next
	}
}

// bounds returns the lower/upper key for a slot inside sib (already sorted,
// excluding the moved task).
//
// Mirrors `neighbours()` in src/store/tasks.ts: when only one anchor
// (`beforeID` or `afterID`) is supplied, the opposite bound is the adjacent
// sibling in sib, not the open end of the list — otherwise inserting "before
// B" would jump to index 0, and inserting "after A" would compute
// `ceiling(A.key)` and collide with the next sibling.
func bounds(sib []sibling, exclude, afterID, beforeID *string) (after, before *string) {
	filtered := make([]sibling, 0, len(sib))
	for _, s := range sib {
		if exclude != nil && s.id == *exclude {
			continue
		}
		filtered = append(filtered, s)
	}
	idxOf := func(id string) int {
		for i, s := range filtered {
			if s.id == id {
				return i
			}
		}
		return -1
	}
	ai, bi := -1, -1
	if afterID != nil {
		ai = idxOf(*afterID)
	}
	if beforeID != nil {
		bi = idxOf(*beforeID)
	}
	switch {
	case ai >= 0 && bi >= 0 && ai < bi:
		return &filtered[ai].key, &filtered[bi].key
	case bi >= 0:
		var prev *string
		if bi > 0 {
			prev = &filtered[bi-1].key
		}
		return prev, &filtered[bi].key
	case ai >= 0:
		var next *string
		if ai+1 < len(filtered) {
			next = &filtered[ai+1].key
		}
		return &filtered[ai].key, next
	}
	if n := len(filtered); n > 0 {
		return &filtered[n-1].key, nil
	}
	return nil, nil
}

// resolveKey computes the ordering key for a slot, trusting a client key only
// when it is canonical, within MaxKeyLen, and really falls between the
// neighbours. Rebalances the list when the key would get unreasonably long
// (happens after a few hundred appends/prepends).
func resolveKey(c q, parentID, exclude, afterID, beforeID, clientKey *string, keyUpdates *[]models.KeyUpdate) (string, error) {
	all, err := siblings(c, parentID)
	if err != nil {
		return "", err
	}
	after, before := bounds(all, exclude, afterID, beforeID)
	if clientKey != nil && len(*clientKey) <= ordering.MaxKeyLen &&
		ordering.IsBetween(*clientKey, deref(after, ""), deref(before, "")) {
		return *clientKey, nil
	}
	key, keyErr := ordering.Between(deref(after, ""), deref(before, ""))
	if keyErr == nil && len(key) <= ordering.MaxKeyLen {
		return key, nil
	}
	fresh, err := rebalance(c, parentID)
	if err != nil {
		return "", err
	}
	// The moved task (when excluded) is renumbered at its old slot by the
	// rebalance, but MoveTask writes its real destination key itself.
	// Reporting the stale slot key for it would revert its order when the
	// client applies KeyUpdates after the task.
	for _, u := range fresh {
		if exclude != nil && u.ID == *exclude {
			continue
		}
		*keyUpdates = append(*keyUpdates, u)
	}
	rebalanced := make([]sibling, len(fresh))
	for i, u := range fresh {
		rebalanced[i] = sibling{id: u.ID, key: u.OrderKey}
	}
	after, before = bounds(rebalanced, exclude, afterID, beforeID)
	return ordering.Between(deref(after, ""), deref(before, ""))
}

func rebalance(c q, parentID *string) ([]models.KeyUpdate, error) {
	all, err := siblings(c, parentID)
	if err != nil {
		return nil, err
	}
	keys := ordering.EvenlySpaced(len(all))
	updates := make([]models.KeyUpdate, 0, len(all))
	for i, s := range all {
		if s.key != keys[i] {
			if _, err := c.ExecContext(ctxBG, "UPDATE tasks SET order_key = ?1 WHERE id = ?2", keys[i], s.id); err != nil {
				return nil, err
			}
		}
		updates = append(updates, models.KeyUpdate{ID: s.id, OrderKey: keys[i]})
	}
	return updates, nil
}
