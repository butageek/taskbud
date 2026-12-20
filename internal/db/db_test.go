package db

import (
	"encoding/json"
	"errors"
	"path/filepath"
	"strconv"
	"testing"

	"github.com/butageek/taskbud/internal/models"
	"github.com/butageek/taskbud/internal/ordering"
)

func newDB(t *testing.T) *DB {
	t.Helper()
	d, err := OpenMemory()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = d.Close() })
	return d
}

func input(title string) models.CreateTaskInput {
	return models.CreateTaskInput{Title: title}
}

// child is an input for a task under parentID.
func child(title string, parentID string) models.CreateTaskInput {
	in := input(title)
	in.ParentID = &parentID
	return in
}

func create(t *testing.T, d *DB, in models.CreateTaskInput) *models.Task {
	t.Helper()
	r, err := d.CreateTask(in)
	if err != nil {
		t.Fatalf("create %q: %v", in.Title, err)
	}
	return &r.Task
}

// titles lists the titles under parent, in order.
func titles(t *testing.T, d *DB, parent *string) []string {
	t.Helper()
	tasks, err := d.ListTasks(true)
	if err != nil {
		t.Fatal(err)
	}
	var out []string
	for _, task := range tasks {
		if (parent == nil && task.ParentID == nil) || (parent != nil && task.ParentID != nil && *task.ParentID == *parent) {
			out = append(out, task.Title)
		}
	}
	return out
}

func set(status models.Status) models.UpdateTaskInput {
	var in models.UpdateTaskInput
	in.Status = patchOf(status)
	return in
}

func TestCreateAppendsInOrder(t *testing.T) {
	d := newDB(t)
	for _, title := range []string{"a", "b", "c"} {
		create(t, d, input(title))
	}
	if got := titles(t, d, nil); len(got) != 3 || got[0] != "a" || got[1] != "b" || got[2] != "c" {
		t.Fatalf("titles = %v", got)
	}
}

func TestInsertBeforeAndAfter(t *testing.T) {
	d := newDB(t)
	a := create(t, d, input("a"))
	b := create(t, d, input("b"))
	between := input("between")
	between.AfterID, between.BeforeID = &a.ID, &b.ID
	create(t, d, between)
	first := input("first")
	first.BeforeID = &a.ID
	create(t, d, first)
	if got := titles(t, d, nil); len(got) != 4 || got[0] != "first" || got[1] != "a" || got[2] != "between" || got[3] != "b" {
		t.Fatalf("titles = %v", got)
	}
}

func TestClientKeyIsAcceptedOnlyWhenValid(t *testing.T) {
	d := newDB(t)
	a := create(t, d, input("a"))
	// A bogus key (not between) → the store recomputes.
	bogus := input("b")
	bogus.OrderKey = ptr("0")
	b := create(t, d, bogus)
	if !(b.OrderKey > a.OrderKey) {
		t.Fatalf("b.key %q should sort after a.key %q", b.OrderKey, a.OrderKey)
	}
	// A valid client key → kept verbatim.
	valid := input("c")
	valid.OrderKey = ptr("X")
	c := create(t, d, valid)
	if c.OrderKey != "X" {
		t.Fatalf("c.key = %q, want X", c.OrderKey)
	}
	// A valid key outside the slot (not after the last sibling) → recomputed.
	stale := input("d")
	stale.OrderKey = ptr("A")
	e := create(t, d, stale)
	if !(e.OrderKey > c.OrderKey) {
		t.Fatalf("d.key %q should sort after c.key %q", e.OrderKey, c.OrderKey)
	}
}

func TestMoveReparentsAndRejectsCycles(t *testing.T) {
	d := newDB(t)
	a := create(t, d, input("a"))
	b := create(t, d, input("b"))
	c := create(t, d, child("c", b.ID))
	var validation *models.ValidationError
	// Moving a parent with subtasks under another task would create a second
	// subtask level, so it is refused.
	_, err := d.MoveTask(models.MoveTaskInput{ID: b.ID, NewParentID: &a.ID})
	if !errors.As(err, &validation) {
		t.Fatalf("moving a task with subtasks under another task: err = %v, want a validation error", err)
	}
	// A leaf subtask can move to another parent.
	moved, err := d.MoveTask(models.MoveTaskInput{ID: c.ID, NewParentID: &a.ID})
	if err != nil {
		t.Fatal(err)
	}
	if moved.Task.ParentID == nil || *moved.Task.ParentID != a.ID {
		t.Fatalf("moved.parentId = %v", moved.Task.ParentID)
	}
	// A subtask cannot become a parent: moving under c would nest two levels.
	d2 := create(t, d, child("d", b.ID))
	_, err = d.MoveTask(models.MoveTaskInput{ID: d2.ID, NewParentID: &c.ID})
	if !errors.As(err, &validation) {
		t.Fatalf("moving under a subtask: err = %v, want a validation error", err)
	}
	// Moving under a descendant is still refused as a cycle.
	_, err = d.MoveTask(models.MoveTaskInput{ID: a.ID, NewParentID: &c.ID})
	if !errors.As(err, &validation) {
		t.Fatalf("moving under a descendant: err = %v, want a validation error", err)
	}
	// Moving under itself is a cycle too.
	_, err = d.MoveTask(models.MoveTaskInput{ID: a.ID, NewParentID: &a.ID})
	if !errors.As(err, &validation) {
		t.Fatalf("moving under itself: err = %v, want a validation error", err)
	}
	// A parent that does not exist is a not-found error.
	missing := "nope"
	_, err = d.MoveTask(models.MoveTaskInput{ID: a.ID, NewParentID: &missing})
	var notFound *models.NotFoundError
	if !errors.As(err, &notFound) || notFound.ID != missing {
		t.Fatalf("moving under a missing task: err = %v", err)
	}
}

func TestSubtasksLimitedToOneLevel(t *testing.T) {
	d := newDB(t)
	parent := create(t, d, input("parent"))
	childTask := create(t, d, child("child", parent.ID))
	// A subtask cannot itself have subtasks, whether created or moved in.
	_, err := d.CreateTask(child("grandchild", childTask.ID))
	var validation *models.ValidationError
	if !errors.As(err, &validation) {
		t.Fatalf("creating a subtask under a subtask: err = %v, want a validation error", err)
	}
	other := create(t, d, input("other"))
	_, err = d.MoveTask(models.MoveTaskInput{ID: other.ID, NewParentID: &childTask.ID})
	if !errors.As(err, &validation) {
		t.Fatalf("moving under a subtask: err = %v, want a validation error", err)
	}
	// Outdenting a subtask to the root and moving a root with its subtasks
	// are both fine: neither creates a second level.
	outdented, err := d.MoveTask(models.MoveTaskInput{ID: childTask.ID, NewParentID: nil})
	if err != nil {
		t.Fatal(err)
	}
	if outdented.Task.ParentID != nil {
		t.Fatalf("outdented.parentId = %v, want nil", outdented.Task.ParentID)
	}
	if _, err := d.CreateTask(child("child2", other.ID)); err != nil {
		t.Fatal(err)
	}
	if _, err := d.MoveTask(models.MoveTaskInput{ID: other.ID, NewParentID: nil, AfterID: &parent.ID}); err != nil {
		t.Fatalf("reordering a root with subtasks at the root: %v", err)
	}
}

func TestSubtaskDatesRespectParentBounds(t *testing.T) {
	d := newDB(t)
	parentInput := input("parent")
	parentInput.StartDate = ptr("2026-05-10")
	parentInput.DueDate = ptr("2026-05-20")
	parent := create(t, d, parentInput)

	// A subtask may start on the parent's start date and be due on its due
	// date, but not go outside that window.
	boundary := child("boundary", parent.ID)
	boundary.StartDate = ptr("2026-05-10")
	boundary.DueDate = ptr("2026-05-20")
	childTask := create(t, d, boundary)

	var validation *models.ValidationError
	tooEarly := child("too early", parent.ID)
	tooEarly.StartDate = ptr("2026-05-09")
	if _, err := d.CreateTask(tooEarly); !errors.As(err, &validation) {
		t.Fatalf("subtask starting before parent: err = %v, want a validation error", err)
	}
	tooLate := child("too late", parent.ID)
	tooLate.DueDate = ptr("2026-05-21")
	if _, err := d.CreateTask(tooLate); !errors.As(err, &validation) {
		t.Fatalf("subtask due after parent: err = %v, want a validation error", err)
	}

	// Updating a subtask outside the window is refused and changes nothing.
	_, err := d.UpdateTask(childTask.ID, withStart("2026-05-09"))
	if !errors.As(err, &validation) {
		t.Fatalf("updating subtask start before parent: err = %v, want a validation error", err)
	}
	_, err = d.UpdateTask(childTask.ID, withDue("2026-05-21"))
	if !errors.As(err, &validation) {
		t.Fatalf("updating subtask due after parent: err = %v, want a validation error", err)
	}
	stored, err := d.GetTask(childTask.ID)
	if err != nil || stored.StartDate == nil || *stored.StartDate != "2026-05-10" || stored.DueDate == nil || *stored.DueDate != "2026-05-20" {
		t.Fatalf("refused date updates changed the subtask: %+v, %v", stored, err)
	}

	// Moving the parent's bounds inward past a subtask is refused too.
	_, err = d.UpdateTask(parent.ID, withStart("2026-05-11"))
	if !errors.As(err, &validation) {
		t.Fatalf("parent start after subtask start: err = %v, want a validation error", err)
	}
	_, err = d.UpdateTask(parent.ID, withDue("2026-05-19"))
	if !errors.As(err, &validation) {
		t.Fatalf("parent due before subtask due: err = %v, want a validation error", err)
	}

	// Clearing a parent bound removes the constraint on that side.
	var clearStart models.UpdateTaskInput
	clearStart.StartDate = nullPatch[string]()
	if _, err := d.UpdateTask(parent.ID, clearStart); err != nil {
		t.Fatal(err)
	}
	if _, err := d.UpdateTask(childTask.ID, withStart("2026-05-01")); err != nil {
		t.Fatalf("subtask start after parent start was cleared: %v", err)
	}

	// Reparenting a task must respect the new parent's bounds.
	mover := create(t, d, input("mover"))
	if _, err := d.UpdateTask(mover.ID, withDue("2026-05-25")); err != nil {
		t.Fatal(err)
	}
	_, err = d.MoveTask(models.MoveTaskInput{ID: mover.ID, NewParentID: &parent.ID})
	if !errors.As(err, &validation) {
		t.Fatalf("moving a task due after its new parent: err = %v, want a validation error", err)
	}
	if _, err := d.UpdateTask(mover.ID, withDue("2026-05-20")); err != nil {
		t.Fatal(err)
	}
	if _, err := d.MoveTask(models.MoveTaskInput{ID: mover.ID, NewParentID: &parent.ID}); err != nil {
		t.Fatalf("moving a task within its new parent's dates: %v", err)
	}
}

func TestDeleteCascades(t *testing.T) {
	d := newDB(t)
	a := create(t, d, input("a"))
	b := create(t, d, child("b", a.ID))
	removed, err := d.DeleteTask(a.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(removed) != 2 {
		t.Fatalf("removed = %v", removed)
	}
	if _, err := d.GetTask(b.ID); err == nil {
		t.Fatal("b should be gone with its parent")
	}
	if _, err := d.DeleteTask(a.ID); err == nil {
		t.Fatal("deleting a missing task fails")
	}
}

func TestUpdatePatchesAndTracksCompletion(t *testing.T) {
	d := newDB(t)
	a := create(t, d, input("a"))
	done, err := d.UpdateTask(a.ID, set(models.StatusDone))
	if err != nil {
		t.Fatal(err)
	}
	if done.Task.Status != models.StatusDone || done.Task.CompletedAt == nil {
		t.Fatalf("done = %+v", done.Task)
	}
	// A full patch: due date set, estimate set, notes set, title trimmed.
	var patch models.UpdateTaskInput
	patch.DueDate = patchOfString("2030-01-02")
	patch.EstimateMinutes = patchOfInt64(90)
	patch.Notes = patchOfString("n")
	patch.Title = patchOfString("  A  ")
	patch.Status = patchOfStringStatus("done")
	patched, err := d.UpdateTask(a.ID, patch)
	if err != nil {
		t.Fatal(err)
	}
	if patched.Task.DueDate == nil || *patched.Task.DueDate != "2030-01-02" || patched.Task.Title != "A" ||
		patched.Task.Notes != "n" || *patched.Task.EstimateMinutes != 90 || patched.Task.Status != models.StatusDone {
		t.Fatalf("patched = %+v", patched.Task)
	}
	// null clears.
	var clear models.UpdateTaskInput
	clear.DueDate = nullPatch[string]()
	cleared, err := d.UpdateTask(a.ID, clear)
	if err != nil {
		t.Fatal(err)
	}
	if cleared.Task.DueDate != nil || cleared.Task.Status != models.StatusDone || cleared.Task.Notes != "n" {
		t.Fatalf("cleared = %+v", cleared.Task)
	}
	// Out-of-range values are refused and change nothing.
	for _, bad := range []models.UpdateTaskInput{
		func() models.UpdateTaskInput { var in models.UpdateTaskInput; in.Priority = patchOfInt64(9); return in }(),
		func() models.UpdateTaskInput {
			var in models.UpdateTaskInput
			in.EstimateMinutes = patchOfInt64(60*24*30 + 1)
			return in
		}(),
		func() models.UpdateTaskInput {
			var in models.UpdateTaskInput
			in.DueDate = patchOfString("2030-02-30")
			return in
		}(),
		func() models.UpdateTaskInput {
			var in models.UpdateTaskInput
			in.Title = nullPatch[string]()
			return in
		}(),
	} {
		if _, err := d.UpdateTask(a.ID, bad); err == nil {
			t.Fatalf("patch %+v should be refused", bad)
		}
	}
	after, _ := d.GetTask(a.ID)
	if after.Title != "A" || after.DueDate != nil || after.Priority != 0 {
		t.Fatalf("a refused patch changed the task: %+v", after)
	}
	// An empty patch changes nothing but updated_at, which moves forward.
	before, _ := d.GetTask(a.ID)
	same, err := d.UpdateTask(a.ID, models.UpdateTaskInput{})
	if err != nil {
		t.Fatal(err)
	}
	untouched := same.Task
	untouched.UpdatedAt = before.UpdatedAt
	if got, _ := json.Marshal(untouched); string(got) != taskJSON(t, *before) {
		t.Fatalf("empty patch changed the task: %+v → %+v", *before, same.Task)
	}
	if same.Task.UpdatedAt < before.UpdatedAt {
		t.Fatalf("updated_at went backwards: %s → %s", before.UpdatedAt, same.Task.UpdatedAt)
	}
	if _, err := d.UpdateTask("missing", set(models.StatusDone)); err == nil {
		t.Fatal("patching a missing task fails")
	}
}

func TestSearchFindsWordsAndPrefixes(t *testing.T) {
	d := newDB(t)
	create(t, d, input("Write quarterly report"))
	create(t, d, input("Buy oat milk"))
	if !d.FTSEnabled() {
		t.Fatal("the bundled SQLite should have FTS5")
	}
	hits, err := d.Search("wri", 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(hits) != 1 || hits[0].Title != "Write quarterly report" {
		t.Fatalf("hits = %+v", hits)
	}
	if hits, _ = d.Search("milk", 10); len(hits) != 1 {
		t.Fatalf("milk hits = %+v", hits)
	}
	if hits, _ = d.Search(`"; --`, 10); len(hits) != 0 {
		t.Fatalf("garbage query hits = %+v", hits)
	}
	if hits, _ = d.Search("   ", 10); len(hits) != 0 {
		t.Fatalf("blank query hits = %+v", hits)
	}
	// A broken index makes every FTS query fail: search falls back to LIKE.
	create(t, d, input("100% _done_"))
	if _, err := d.store.Exec("DROP TABLE tasks_fts"); err != nil {
		t.Fatal(err)
	}
	if hits, err := d.Search("milk", 10); err != nil || len(hits) != 1 {
		t.Fatalf("fallback milk hits = %+v, %v", hits, err)
	}
	d.fts = false
	if hits, _ := d.Search("milk", 10); len(hits) != 1 {
		t.Fatalf("LIKE milk hits = %+v", hits)
	}
	if hits, _ := d.Search("quarterly buy", 10); len(hits) != 0 {
		t.Fatalf("LIKE is per row, not per word: %+v", hits)
	}
	// LIKE metacharacters are literal in the fallback.
	if hits, _ := d.Search("%", 10); len(hits) != 1 || hits[0].Title != "100% _done_" {
		t.Fatalf("'%%' hits = %+v", hits)
	}
	if hits, _ := d.Search("_", 10); len(hits) != 1 || hits[0].Title != "100% _done_" {
		t.Fatalf("'_' hits = %+v", hits)
	}
	if hits, _ := d.Search("100% _done_", 10); len(hits) != 1 {
		t.Fatalf("literal title hits = %+v", hits)
	}
	// A limit is honored.
	if hits, _ := d.Search("report", 0); len(hits) != 0 {
		t.Fatalf("limit 0 hits = %+v", hits)
	}
}

func TestLongListsTriggerRebalance(t *testing.T) {
	d := newDB(t)
	sawRebalance := false
	for i := range 400 {
		r, err := d.CreateTask(input("t" + strconv.Itoa(i)))
		if err != nil {
			t.Fatal(err)
		}
		sawRebalance = sawRebalance || len(r.KeyUpdates) > 0
	}
	if !sawRebalance {
		t.Fatal("400 appends should have rebalanced")
	}
	tasks, _ := d.ListTasks(false)
	keys := map[string]bool{}
	for _, task := range tasks {
		if len(task.OrderKey) > ordering.MaxKeyLen {
			t.Fatalf("key %q is longer than MaxKeyLen", task.OrderKey)
		}
		if keys[task.OrderKey] {
			t.Fatalf("duplicate key %q", task.OrderKey)
		}
		keys[task.OrderKey] = true
	}
	// An explicit rebalance renumbers without changing the order.
	before := titles(t, d, nil)
	updates, err := d.Rebalance(nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(updates) != 400 {
		t.Fatalf("rebalance returned %d updates", len(updates))
	}
	after := titles(t, d, nil)
	if len(after) != len(before) {
		t.Fatal("rebalance changed the list")
	}
	for i := range after {
		if after[i] != before[i] {
			t.Fatal("rebalance reordered the list")
		}
	}
}

func TestSingleAnchorBeforeAndAfterRespectNeighbours(t *testing.T) {
	d := newDB(t)
	a := create(t, d, input("a"))
	b := create(t, d, input("b"))
	c := create(t, d, input("c"))

	// Only `beforeId` on a middle sibling must land between a and b, not at index 0.
	beforeB := input("before_b")
	beforeB.BeforeID = &b.ID
	p := create(t, d, beforeB)
	// Only `afterId` on a non-last sibling must land between b and c without colliding with c.
	afterB := input("after_b")
	afterB.AfterID = &b.ID
	q := create(t, d, afterB)
	if q.OrderKey == c.OrderKey {
		t.Fatal("after_b collided with c")
	}
	if !(a.OrderKey < p.OrderKey && p.OrderKey < b.OrderKey) || !(b.OrderKey < q.OrderKey && q.OrderKey < c.OrderKey) {
		t.Fatalf("a=%s before_b=%s b=%s after_b=%s c=%s", a.OrderKey, p.OrderKey, b.OrderKey, q.OrderKey, c.OrderKey)
	}

	// Move c before b using only `beforeId`: must land between before_b and b.
	if _, err := d.MoveTask(models.MoveTaskInput{ID: c.ID, BeforeID: &b.ID}); err != nil {
		t.Fatal(err)
	}
	if got := titles(t, d, nil); len(got) != 5 || got[0] != "a" || got[1] != "before_b" || got[2] != "c" || got[3] != "b" || got[4] != "after_b" {
		t.Fatalf("titles = %v", got)
	}
}

func TestSameParentMoveRebalanceExcludesMovedTaskFromKeyUpdates(t *testing.T) {
	d := newDB(t)
	a := create(t, d, input("a"))
	b := create(t, d, input("b"))
	c := create(t, d, input("c"))
	// Adjacent long keys: Between(a, b) would exceed MaxKeyLen, so moving c
	// between them rebalances the sibling list first.
	keyA := repeat("U", ordering.MaxKeyLen+1)
	keyB := keyA + "U"
	for id, key := range map[string]string{a.ID: keyA, b.ID: keyB} {
		if _, err := d.store.Exec("UPDATE tasks SET order_key = ?1 WHERE id = ?2", key, id); err != nil {
			t.Fatal(err)
		}
	}
	res, err := d.MoveTask(models.MoveTaskInput{ID: c.ID, AfterID: &a.ID, BeforeID: &b.ID})
	if err != nil {
		t.Fatal(err)
	}
	for _, u := range res.KeyUpdates {
		if u.ID == c.ID {
			t.Fatalf("KeyUpdates contains the moved task with stale key %q; result task key is %q", u.OrderKey, res.Task.OrderKey)
		}
	}
	stored, err := d.GetTask(c.ID)
	if err != nil {
		t.Fatal(err)
	}
	if stored.OrderKey != res.Task.OrderKey {
		t.Fatalf("stored key %q != returned key %q", stored.OrderKey, res.Task.OrderKey)
	}
	// The siblings' rebalanced keys are reported and match SQLite.
	for _, u := range res.KeyUpdates {
		sibling, err := d.GetTask(u.ID)
		if err != nil {
			t.Fatal(err)
		}
		if sibling.OrderKey != u.OrderKey {
			t.Fatalf("sibling %s: KeyUpdate %q != stored %q", u.ID, u.OrderKey, sibling.OrderKey)
		}
	}
	if got := titles(t, d, nil); len(got) != 3 || got[0] != "a" || got[1] != "c" || got[2] != "b" {
		t.Fatalf("titles = %v, want [a c b]", got)
	}
}

func TestOverlongClientKeyTriggersRebalance(t *testing.T) {
	d := newDB(t)
	create(t, d, input("a"))
	long := input("b")
	long.OrderKey = ptr("V" + repeat("U", ordering.MaxKeyLen+2))
	res, err := d.CreateTask(long)
	if err != nil {
		t.Fatal(err)
	}
	if len(res.Task.OrderKey) > ordering.MaxKeyLen {
		t.Fatalf("key %q is too long", res.Task.OrderKey)
	}
}

func repeat(s string, n int) string {
	out := make([]byte, 0, len(s)*n)
	for range n {
		out = append(out, s...)
	}
	return string(out)
}

func TestNormalizesDatesAndPreservesCompletedAt(t *testing.T) {
	d := newDB(t)
	in := input("a")
	in.DueDate, in.Status = ptr("2026-1-5"), statusPtr(models.StatusDone)
	a := create(t, d, in)
	if a.DueDate == nil || *a.DueDate != "2026-01-05" {
		t.Fatalf("dueDate = %v", a.DueDate)
	}
	firstDone := a.CompletedAt
	if firstDone == nil {
		t.Fatal("a done task has completedAt")
	}
	same, err := d.UpdateTask(a.ID, set(models.StatusDone))
	if err != nil {
		t.Fatal(err)
	}
	if same.Task.CompletedAt == nil || *same.Task.CompletedAt != *firstDone {
		t.Fatalf("completedAt moved: %v → %v", firstDone, same.Task.CompletedAt)
	}
	// A blank date clears; a malformed one is refused with the reason.
	blank, _ := d.UpdateTask(a.ID, withDue("   "))
	if blank.Task.DueDate != nil {
		t.Fatalf("a blank dueDate should clear: %v", blank.Task.DueDate)
	}
	_, err = d.UpdateTask(a.ID, withDue("01/02/2026"))
	var validation *models.ValidationError
	if !errors.As(err, &validation) || validation.Msg != `invalid date "01/02/2026", expected YYYY-MM-DD` {
		t.Fatalf("err = %v", err)
	}
	if _, err := d.CreateTask(func() models.CreateTaskInput { in := input("x"); in.DueDate = ptr("2026-13-01"); return in }()); err == nil {
		t.Fatal("month 13 should be refused")
	}
	if _, err := d.CreateTask(func() models.CreateTaskInput { in := input("x"); in.ParentID = ptr("missing"); return in }()); err == nil {
		t.Fatal("an unknown parent should be refused")
	}
	// An unknown status value over JSON is an error at the boundary, and the
	// store never sees it; a duplicate id is refused here.
	dup := input("dup")
	dup.ID = a.ID
	if _, err := d.CreateTask(dup); err == nil || err.Error() != "task id "+a.ID+" already exists" {
		t.Fatalf("duplicate id: err = %v", err)
	}
	if _, err := d.CreateTask(input("   ")); err == nil || err.Error() != "title must not be empty" {
		t.Fatalf("blank title: err = %v", err)
	}
	long := input(repeat("é", 501))
	if _, err := d.CreateTask(long); err == nil || err.Error() != "title is too long (500 chars max)" {
		t.Fatalf("long title: err = %v", err)
	}
	if _, err := d.CreateTask(func() models.CreateTaskInput { in := input("p"); in.Priority = i64(4); return in }()); err == nil {
		t.Fatal("priority 4 should be refused")
	}
}

func TestCompletionCascadesDownButNotUp(t *testing.T) {
	d := newDB(t)
	parent := create(t, d, input("parent"))
	a := create(t, d, child("a", parent.ID))
	b := create(t, d, child("b", parent.ID))

	// Completing one subtask leaves the parent open while its sibling is open.
	r, err := d.UpdateTask(a.ID, set(models.StatusDone))
	if err != nil {
		t.Fatal(err)
	}
	if r.Task.Status != models.StatusDone {
		t.Fatal("a should be done")
	}
	if got, _ := d.GetTask(parent.ID); got.Status != models.StatusTodo {
		t.Fatal("parent should stay open while b is")
	}

	// Completing the last open child leaves the parent open too: parents are
	// checked off explicitly, not inferred from their subtasks.
	r, err = d.UpdateTask(b.ID, set(models.StatusDone))
	if err != nil {
		t.Fatal(err)
	}
	p, _ := d.GetTask(parent.ID)
	if p.Status != models.StatusTodo || p.CompletedAt != nil {
		t.Fatalf("parent = %+v", p)
	}
	if changed(r.Changed, parent.ID) {
		t.Fatalf("parent should not be in changed: %+v", r.Changed)
	}

	// Completing the parent completes every descendant; unchecking one of
	// those children reopens the parent so it never sits above open work.
	if _, err := d.UpdateTask(parent.ID, set(models.StatusDone)); err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{a.ID, b.ID} {
		if got, _ := d.GetTask(id); got.Status != models.StatusDone {
			t.Fatalf("%s should be done", id)
		}
	}
	r, err = d.UpdateTask(b.ID, set(models.StatusTodo))
	if err != nil {
		t.Fatal(err)
	}
	if p, _ = d.GetTask(parent.ID); p.Status != models.StatusTodo || p.CompletedAt != nil {
		t.Fatalf("parent = %+v", p)
	}
	if !changed(r.Changed, parent.ID) {
		t.Fatalf("parent not in changed: %+v", r.Changed)
	}
	if got, _ := d.GetTask(a.ID); got.Status != models.StatusDone {
		t.Fatal("a keeps its own progress")
	}

	// Unchecking the parent itself leaves the children's own progress alone.
	if _, err := d.UpdateTask(parent.ID, set(models.StatusDone)); err != nil {
		t.Fatal(err)
	}
	if _, err := d.UpdateTask(parent.ID, set(models.StatusTodo)); err != nil {
		t.Fatal(err)
	}
	if got, _ := d.GetTask(b.ID); got.Status != models.StatusDone {
		t.Fatal("b keeps its own progress")
	}

	// Adding or moving an open task under a completed parent reopens it, so a
	// done parent never sits above an open subtask.
	if _, err := d.UpdateTask(parent.ID, set(models.StatusDone)); err != nil {
		t.Fatal(err)
	}
	late, err := d.CreateTask(child("late", parent.ID))
	if err != nil {
		t.Fatal(err)
	}
	if got, _ := d.GetTask(parent.ID); got.Status != models.StatusTodo {
		t.Fatal("parent should reopen for a new open subtask")
	}
	if !changed(late.Changed, parent.ID) {
		t.Fatalf("parent not in changed: %+v", late.Changed)
	}

	if _, err := d.UpdateTask(parent.ID, set(models.StatusDone)); err != nil {
		t.Fatal(err)
	}
	stray := create(t, d, input("stray"))
	moved, err := d.MoveTask(models.MoveTaskInput{ID: stray.ID, NewParentID: &parent.ID})
	if err != nil {
		t.Fatal(err)
	}
	if got, _ := d.GetTask(parent.ID); got.Status != models.StatusTodo {
		t.Fatal("parent should reopen for a moved-in open subtask")
	}
	if !changed(moved.Changed, parent.ID) {
		t.Fatalf("parent not in changed: %+v", moved.Changed)
	}
}

func TestOpenCreatesTheDatabaseFileAndPragmas(t *testing.T) {
	path := filepath.Join(t.TempDir(), "data", "nested", "taskbud.db")
	d, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer d.Close()
	create(t, d, input("a"))
	if !d.FTSEnabled() {
		t.Fatal("FTS5 should be available")
	}
	var mode string
	if err := d.store.QueryRow("PRAGMA journal_mode").Scan(&mode); err != nil || mode != "wal" {
		t.Fatalf("journal_mode = %q, %v", mode, err)
	}
	var on int
	if err := d.store.QueryRow("PRAGMA foreign_keys").Scan(&on); err != nil || on != 1 {
		t.Fatalf("foreign_keys = %d, %v", on, err)
	}
	if err := d.store.QueryRow("PRAGMA busy_timeout").Scan(&on); err != nil || on != 5000 {
		t.Fatalf("busy_timeout = %d, %v", on, err)
	}
	if err := d.store.QueryRow("PRAGMA synchronous").Scan(&on); err != nil || on != 1 {
		t.Fatalf("synchronous = %d, %v", on, err)
	}
	// Reopening finds the data and the schema is not applied twice.
	_ = d.Close()
	d, err = Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer d.Close()
	tasks, err := d.ListTasks(false)
	if err != nil || len(tasks) != 1 {
		t.Fatalf("tasks = %+v, %v", tasks, err)
	}
	// The cascade needs foreign keys: a child goes with its parent.
	a := tasks[0]
	create(t, d, child("child", a.ID))
	if removed, _ := d.DeleteTask(a.ID); len(removed) != 2 {
		t.Fatalf("removed = %v", removed)
	}
	if list, _ := d.ListTasks(true); len(list) != 0 {
		t.Fatalf("the cascade left rows behind: %+v", list)
	}
}

// taskJSON is a task without pointer identities, for comparing two reads.
func taskJSON(t *testing.T, task models.Task) string {
	t.Helper()
	out, err := json.Marshal(task)
	if err != nil {
		t.Fatal(err)
	}
	return string(out)
}

func changed(tasks []models.Task, id string) bool {
	for _, task := range tasks {
		if task.ID == id {
			return true
		}
	}
	return false
}

func TestParseDate(t *testing.T) {
	for _, c := range []struct {
		in, want string
	}{
		{"2026-01-05", "2026-01-05"},
		{"2026-1-5", "2026-01-05"},
		{"2024-2-29", "2024-02-29"},
		{"+2026-01-05", "2026-01-05"},
		{"+99999-12-31", "99999-12-31"},
		{"-0001-01-01", "-0001-01-01"},
	} {
		if got, ok := parseDate(c.in); !ok || got != c.want {
			t.Errorf("parseDate(%q) = %q, %v; want %q", c.in, got, ok, c.want)
		}
	}
	for _, bad := range []string{"", "2026-13-01", "2026-00-10", "2026-01-00", "2023-2-29", "2026-01-05x", "01/02/2026", "2026/01/05", "20260105", "20261-01-05", "2026--01", "2026-123-01", "2026-01-123", "abc", " 2026-01-05", "2026-01-05 ", "99999-12-31"} {
		if got, ok := parseDate(bad); ok {
			t.Errorf("parseDate(%q) = %q, should fail", bad, got)
		}
	}
}

func TestNullStatusPatchDefaultsToTodo(t *testing.T) {
	d := newDB(t)
	done := create(t, d, models.CreateTaskInput{Title: "done", Status: statusPtr(models.StatusDone)})
	var patch models.UpdateTaskInput
	patch.Status = nullPatch[models.Status]()
	updated, err := d.UpdateTask(done.ID, patch)
	if err != nil {
		t.Fatal(err)
	}
	if updated.Task.Status != models.StatusTodo || updated.Task.CompletedAt != nil {
		t.Fatalf("null status patch = %+v, want status=todo and completedAt=nil", updated.Task)
	}
	stored, err := d.GetTask(done.ID)
	if err != nil || stored.Status != models.StatusTodo {
		t.Fatalf("stored = %+v, %v", stored, err)
	}
}

func TestOpenHandlesURISpecialCharsInPath(t *testing.T) {
	// `#`, space and `%` are valid on Windows NTFS and Linux alike, and would
	// break an unescaped file: URI.
	path := filepath.Join(t.TempDir(), "user#1 percent%20", "taskbud.db")
	d, err := Open(path)
	if err != nil {
		t.Fatalf("Open(%q): %v", path, err)
	}
	defer d.Close()
	if _, err := d.CreateTask(input("works")); err != nil {
		t.Fatal(err)
	}
	tasks, err := d.ListTasks(false)
	if err != nil || len(tasks) != 1 || tasks[0].Title != "works" {
		t.Fatalf("tasks = %+v, %v", tasks, err)
	}
	if got := dsnFor("C:/Users/a#1?b/taskbud.db"); got != "file:C:/Users/a%231%3Fb/taskbud.db?"+pragmasQuery {
		t.Fatalf("dsnFor(windows path) = %q", got)
	}
	if got := dsnFor("/tmp/a#1/taskbud.db"); got != "file:/tmp/a%231/taskbud.db?"+pragmasQuery {
		t.Fatalf("dsnFor(unix path) = %q", got)
	}
}

// ---- small helpers for concise test fixtures ----

func ptr(s string) *string { return &s }

func i64(v int64) *int64 { return &v }

func statusPtr(s models.Status) *models.Status { return &s }

func patchOf(s models.Status) models.Patch[models.Status] { return models.ValuePatch(s) }

func patchOfString(s string) models.Patch[string] { return models.ValuePatch(s) }

func patchOfInt64(v int64) models.Patch[int64] { return models.ValuePatch(v) }

func patchOfStringStatus(s string) models.Patch[models.Status] {
	return models.ValuePatch(models.Status(s))
}

func nullPatch[T any]() models.Patch[T] { return models.NullPatch[T]() }

func withDue(s string) models.UpdateTaskInput {
	var in models.UpdateTaskInput
	in.DueDate = patchOfString(s)
	return in
}

func withStart(s string) models.UpdateTaskInput {
	var in models.UpdateTaskInput
	in.StartDate = patchOfString(s)
	return in
}
