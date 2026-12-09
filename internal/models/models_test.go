package models

import (
	"encoding/json/jsontext"
	json "encoding/json/v2"
	"strings"
	"testing"
)

// The options mygo decodes call arguments with (ipc.go's decodeOptions).
var decodeOptions = json.JoinOptions(jsontext.EscapeForJS(true), jsontext.AllowInvalidUTF8(true))

func TestPatchTellsAbsentNullAndValueApart(t *testing.T) {
	var in UpdateTaskInput
	if err := json.Unmarshal([]byte(`{"dueDate":null,"estimateMinutes":45,"title":"x","status":"done","priority":null}`), &in, decodeOptions); err != nil {
		t.Fatal(err)
	}
	// dueDate: present and null → cleared.
	if !in.DueDate.IsSet() || !in.DueDate.IsNull() {
		t.Errorf("dueDate = %+v, want present and null", in.DueDate)
	}
	// startDate: absent → left alone.
	if in.StartDate.IsSet() {
		t.Errorf("startDate should be absent")
	}
	if _, ok := in.StartDate.Get(); ok {
		t.Error("an absent patch has no value")
	}
	// estimateMinutes: present with a value.
	if v, ok := in.EstimateMinutes.Get(); !ok || v != 45 {
		t.Errorf("estimateMinutes = %d, %v", v, ok)
	}
	if v, ok := in.Title.Get(); !ok || v != "x" {
		t.Errorf("title = %q, %v", v, ok)
	}
	if v, ok := in.Status.Get(); !ok || v != StatusDone {
		t.Errorf("status = %q, %v", v, ok)
	}
	// priority: null → the zero value, as Rust's unwrap_or_default.
	if v := in.Priority.OrZero(); v != 0 {
		t.Errorf("priority.OrZero() = %d", v)
	}
	if !in.Priority.IsSet() || in.Priority.IsNull() != true {
		t.Errorf("priority = %+v, want present and null", in.Priority)
	}
	if v := in.Notes.OrZero(); v != "" {
		t.Errorf("notes.OrZero() = %q", v)
	}
}

func TestStatusIsStrictOverJSON(t *testing.T) {
	var s Status
	for _, ok := range []string{`"todo"`, `"inProgress"`, `"done"`} {
		if err := json.Unmarshal([]byte(ok), &s); err != nil {
			t.Errorf("%s: %v", ok, err)
		}
	}
	for _, bad := range []string{`"in_progress"`, `"Todo"`, `""`, `5`, `null`} {
		if err := json.Unmarshal([]byte(bad), &s); err == nil {
			t.Errorf("status %s should not decode", bad)
		}
	}
	// The column spelling round-trips through Parse/DB.
	for status, column := range map[Status]string{StatusTodo: "todo", StatusInProgress: "in_progress", StatusDone: "done"} {
		if status.DB() != column || Parse(column) != status {
			t.Errorf("status %q: DB() = %q, Parse(%q) = %q", status, status.DB(), column, Parse(column))
		}
	}
	if Parse("something else") != StatusTodo {
		t.Error("an unknown column value reads as todo")
	}
	out, _ := json.Marshal(StatusInProgress)
	if string(out) != `"inProgress"` {
		t.Errorf("marshals as %s", out)
	}
}

func TestTaskJSONShapeMatchesTheWebviewTypes(t *testing.T) {
	task := Task{ID: "a", Title: "t", Status: StatusTodo, OrderKey: "U", CreatedAt: "c", UpdatedAt: "u"}
	out, err := json.Marshal(task)
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{
		`"parentId":null`, `"dueDate":null`, `"startDate":null`, `"estimateMinutes":null`, `"completedAt":null`,
		`"status":"todo"`, `"priority":0`, `"orderKey":"U"`,
	} {
		if !strings.Contains(string(out), want) {
			t.Errorf("%s lacks %s", out, want)
		}
	}
	var back Task
	if err := json.Unmarshal(out, &back); err != nil {
		t.Fatal(err)
	}
	if back != task {
		t.Errorf("round trip = %+v", back)
	}

	// Empty result lists are [] (what the store folds), never null.
	r, _ := json.Marshal(NewTaskResult(task, nil, nil))
	if !strings.HasSuffix(string(r), `"keyUpdates":[],"changed":[]}`) {
		t.Errorf("TaskResult = %s", r)
	}
	u, _ := json.Marshal(NewUpdateTaskResult(task, nil))
	if !strings.HasSuffix(string(u), `"changed":[]}`) {
		t.Errorf("UpdateTaskResult = %s", u)
	}

	// Inputs take absent and null fields alike as "not given".
	var in CreateTaskInput
	if err := json.Unmarshal([]byte(`{"title":"a","parentId":null,"priority":null,"dueDate":"2030-01-02"}`), &in, decodeOptions); err != nil {
		t.Fatal(err)
	}
	if in.ParentID != nil || in.Priority != nil || in.ID != "" || in.DueDate == nil || *in.DueDate != "2030-01-02" {
		t.Errorf("CreateTaskInput = %+v", in)
	}
	var move MoveTaskInput
	if err := json.Unmarshal([]byte(`{"id":"x","newParentId":null,"beforeId":"b"}`), &move, decodeOptions); err != nil {
		t.Fatal(err)
	}
	if move.ID != "x" || move.NewParentID != nil || move.AfterID != nil || move.BeforeID == nil || *move.BeforeID != "b" {
		t.Errorf("MoveTaskInput = %+v", move)
	}
}

func TestErrors(t *testing.T) {
	if (&ValidationError{Msg: "title must not be empty"}).Error() != "title must not be empty" {
		t.Error("validation error text")
	}
	if (&NotFoundError{ID: "abc"}).Error() != "task abc not found" {
		t.Error("not found error text")
	}
}
