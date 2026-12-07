//! SQLite persistence. All queries live here so the webview never touches SQL.
//!
//! Schema notes
//! - `order_key` is a fractional-indexing key (see [`crate::ordering`]); BINARY
//!   collation makes `ORDER BY order_key` correct.
//! - `tasks_fts` is an FTS5 external-content index kept in sync by triggers. If the
//!   bundled SQLite lacks FTS5 we degrade gracefully to `LIKE` search.

use std::{
    path::Path,
    sync::{Mutex, MutexGuard},
    time::Duration,
};

use chrono::NaiveDate;
use rusqlite::{params, Connection, OptionalExtension, Row};
use uuid::Uuid;

use crate::{
    error::{CoreError, Result},
    models::*,
    ordering,
};

const COLS: &str = "id, parent_id, title, notes, status, priority, due_date, start_date, estimate_minutes, order_key, created_at, updated_at, completed_at";
const T_COLS: &str = "t.id, t.parent_id, t.title, t.notes, t.status, t.priority, t.due_date, t.start_date, t.estimate_minutes, t.order_key, t.created_at, t.updated_at, t.completed_at";

const SCHEMA: &str = r#"
CREATE TABLE IF NOT EXISTS tasks (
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
);
CREATE INDEX IF NOT EXISTS idx_tasks_parent ON tasks(parent_id, order_key);
CREATE INDEX IF NOT EXISTS idx_tasks_status  ON tasks(status);
CREATE INDEX IF NOT EXISTS idx_tasks_due     ON tasks(due_date);
"#;

const FTS: &str = r#"
CREATE VIRTUAL TABLE IF NOT EXISTS tasks_fts USING fts5(
    title, notes,
    content = 'tasks',
    content_rowid = 'rowid',
    tokenize = 'porter unicode61'
);
CREATE TRIGGER IF NOT EXISTS tasks_fts_ai AFTER INSERT ON tasks BEGIN
    INSERT INTO tasks_fts(rowid, title, notes) VALUES (new.rowid, new.title, new.notes);
END;
CREATE TRIGGER IF NOT EXISTS tasks_fts_ad AFTER DELETE ON tasks BEGIN
    INSERT INTO tasks_fts(tasks_fts, rowid, title, notes) VALUES ('delete', old.rowid, old.title, old.notes);
END;
CREATE TRIGGER IF NOT EXISTS tasks_fts_au AFTER UPDATE OF title, notes ON tasks BEGIN
    INSERT INTO tasks_fts(tasks_fts, rowid, title, notes) VALUES ('delete', old.rowid, old.title, old.notes);
    INSERT INTO tasks_fts(rowid, title, notes) VALUES (new.rowid, new.title, new.notes);
END;
"#;

pub struct Db {
    conn: Mutex<Connection>,
    fts: bool,
}

impl Db {
    pub fn open(path: &Path) -> Result<Self> {
        if let Some(dir) = path.parent() {
            if !dir.as_os_str().is_empty() {
                std::fs::create_dir_all(dir)?;
            }
        }
        let conn = Connection::open(path)?;
        Self::init(conn)
    }

    pub fn open_in_memory() -> Result<Self> {
        let conn = Connection::open_in_memory()?;
        Self::init(conn)
    }

    fn init(conn: Connection) -> Result<Self> {
        conn.pragma_update(None, "journal_mode", "WAL")?;
        conn.pragma_update(None, "synchronous", "NORMAL")?;
        conn.busy_timeout(Duration::from_secs(5))?;
        conn.execute_batch(SCHEMA)?;
        conn.pragma_update(None, "foreign_keys", "ON")?;
        let fts = match conn.execute_batch(FTS) {
            Ok(()) => true,
            Err(e) => {
                log::warn!("FTS5 unavailable ({e}); falling back to LIKE search");
                false
            }
        };
        Ok(Self {
            conn: Mutex::new(conn),
            fts,
        })
    }

    fn lock(&self) -> Result<MutexGuard<'_, Connection>> {
        self.conn.lock().map_err(|_| CoreError::Poisoned)
    }

    pub fn fts_enabled(&self) -> bool {
        self.fts
    }

    // ------------------------------------------------------------------ queries

    pub fn list_tasks(&self, include_archived: bool) -> Result<Vec<Task>> {
        let conn = self.lock()?;
        let sql = format!(
            "SELECT {COLS} FROM tasks WHERE (?1 OR archived = 0) ORDER BY parent_id, order_key"
        );
        let mut stmt = conn.prepare_cached(&sql)?;
        let rows = stmt.query_map([include_archived], row_to_task)?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    }

    pub fn get_task(&self, id: &str) -> Result<Task> {
        let conn = self.lock()?;
        get(&conn, id)
    }

    /// Returns every id that would be removed (the task and all descendants).
    pub fn descendant_ids(&self, id: &str) -> Result<Vec<String>> {
        let conn = self.lock()?;
        descendants(&conn, id)
    }

    pub fn search(&self, query: &str, limit: usize) -> Result<Vec<Task>> {
        let q = query.trim();
        if q.is_empty() {
            return Ok(Vec::new());
        }
        let conn = self.lock()?;
        if self.fts {
            let expr = q
                .split_whitespace()
                .map(|term| format!("\"{}\"*", term.replace('"', "\"\"")))
                .collect::<Vec<_>>()
                .join(" ");
            // JOIN (not `rowid IN (SELECT ... ORDER BY rank)`) so SQLite preserves
            // FTS5 relevance ordering before applying LIMIT.
            let sql = format!(
                "SELECT {T_COLS} FROM tasks t JOIN tasks_fts ON tasks_fts.rowid = t.rowid \
                 WHERE t.archived = 0 AND tasks_fts MATCH ?1 ORDER BY tasks_fts.rank LIMIT ?2"
            );
            if let Ok(mut stmt) = conn.prepare_cached(&sql) {
                if let Ok(rows) = stmt.query_map(params![expr, limit as i64], row_to_task) {
                    if let Ok(tasks) = rows.collect::<rusqlite::Result<Vec<_>>>() {
                        return Ok(tasks);
                    }
                }
            }
            log::debug!("FTS query {q:?} failed; falling back to LIKE");
        }
        let pattern = format!(
            "%{}%",
            q.replace('\\', "\\\\")
                .replace('%', "\\%")
                .replace('_', "\\_")
        );
        let sql = format!(
            "SELECT {COLS} FROM tasks WHERE archived = 0 AND (title LIKE ?1 ESCAPE '\\' OR notes LIKE ?1 ESCAPE '\\') LIMIT ?2"
        );
        let mut stmt = conn.prepare_cached(&sql)?;
        let rows = stmt.query_map(params![pattern, limit as i64], row_to_task)?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    }

    // ---------------------------------------------------------------- mutations

    pub fn create_task(&self, input: CreateTaskInput) -> Result<TaskResult> {
        let title = validate_title(&input.title)?;
        let parent_id = blank_to_none(input.parent_id);
        let priority = validate_priority(input.priority.unwrap_or(0))?;
        let due_date = validate_date(input.due_date)?;
        let start_date = validate_date(input.start_date)?;
        let estimate_minutes = validate_estimate(input.estimate_minutes)?;
        let id = blank_to_none(input.id).unwrap_or_else(|| Uuid::new_v4().to_string());
        let now = now_iso();
        let status = input.status.unwrap_or_default();
        let completed_at = (status == Status::Done).then(|| now.clone());
        let notes = input.notes.unwrap_or_default();

        let mut conn = self.lock()?;
        let tx = conn.transaction()?;
        if let Some(p) = &parent_id {
            get(&tx, p)?;
        }
        let exists: bool = tx
            .query_row("SELECT 1 FROM tasks WHERE id = ?1", [&id], |_| Ok(()))
            .optional()?
            .is_some();
        if exists {
            return Err(CoreError::Validation(format!(
                "task id {id} already exists"
            )));
        }
        let mut key_updates = Vec::new();
        let order_key = resolve_key(
            &tx,
            parent_id.as_deref(),
            None,
            input.after_id.as_deref(),
            input.before_id.as_deref(),
            input.order_key.as_deref(),
            &mut key_updates,
        )?;
        let task = Task {
            id: id.clone(),
            parent_id: parent_id.clone(),
            title,
            notes,
            status,
            priority,
            due_date,
            start_date,
            estimate_minutes,
            order_key,
            created_at: now.clone(),
            updated_at: now.clone(),
            completed_at,
        };
        tx.execute(
            "INSERT INTO tasks (id, parent_id, title, notes, status, priority, due_date, start_date, estimate_minutes, order_key, created_at, updated_at, completed_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
            params![
                task.id,
                task.parent_id,
                task.title,
                task.notes,
                task.status.as_str(),
                task.priority,
                task.due_date,
                task.start_date,
                task.estimate_minutes,
                task.order_key,
                task.created_at,
                task.updated_at,
                task.completed_at,
            ],
        )?;
        // An open task under a completed parent means the parent is no longer
        // complete; reopen it (and its ancestors) just like unchecking would.
        let mut changed = Vec::new();
        if task.status != Status::Done {
            reopen_ancestors(&tx, &task, &now, &mut changed)?;
        }
        tx.commit()?;
        Ok(TaskResult {
            task,
            key_updates,
            changed,
        })
    }

    pub fn update_task(&self, id: &str, input: UpdateTaskInput) -> Result<UpdateTaskResult> {
        let mut conn = self.lock()?;
        let tx = conn.transaction()?;
        let mut task = get(&tx, id)?;
        let now = now_iso();
        let prev_status = task.status;

        if let Some(t) = input.title {
            task.title = validate_title(&t.unwrap_or_default())?;
        }
        if let Some(n) = input.notes {
            task.notes = n.unwrap_or_default();
        }
        if let Some(s) = input.status {
            let next_status = s.unwrap_or_default();
            if next_status != task.status {
                task.completed_at = (next_status == Status::Done).then(|| now.clone());
            } else if next_status == Status::Done && task.completed_at.is_none() {
                task.completed_at = Some(now.clone());
            }
            task.status = next_status;
        }
        if let Some(p) = input.priority {
            task.priority = validate_priority(p.unwrap_or(0))?;
        }
        if let Some(d) = input.due_date {
            task.due_date = validate_date(d)?;
        }
        if let Some(d) = input.start_date {
            task.start_date = validate_date(d)?;
        }
        if let Some(e) = input.estimate_minutes {
            task.estimate_minutes = validate_estimate(e)?;
        }
        task.updated_at = now.clone();

        tx.execute(
            "UPDATE tasks SET title = ?1, notes = ?2, status = ?3, priority = ?4, due_date = ?5, start_date = ?6, estimate_minutes = ?7, updated_at = ?8, completed_at = ?9 WHERE id = ?10",
            params![
                task.title,
                task.notes,
                task.status.as_str(),
                task.priority,
                task.due_date,
                task.start_date,
                task.estimate_minutes,
                task.updated_at,
                task.completed_at,
                task.id
            ],
        )?;

        // Completion is a tree operation, not a row operation: checking a
        // parent completes its subtree, and checking the last open child
        // completes the parent. Unchecking a child undoes that completion.
        let mut changed = Vec::new();
        if task.status != prev_status {
            if task.status == Status::Done {
                cascade_done(&tx, &task, &now, &mut changed)?;
                complete_ancestors(&tx, &task, &now, &mut changed)?;
            } else if prev_status == Status::Done {
                reopen_ancestors(&tx, &task, &now, &mut changed)?;
            }
        }

        tx.commit()?;
        Ok(UpdateTaskResult { task, changed })
    }

    pub fn delete_task(&self, id: &str) -> Result<Vec<String>> {
        let mut conn = self.lock()?;
        let tx = conn.transaction()?;
        let ids = descendants(&tx, id)?;
        let n = tx.execute("DELETE FROM tasks WHERE id = ?1", [id])?;
        if n == 0 {
            return Err(CoreError::TaskNotFound(id.to_string()));
        }
        tx.commit()?;
        Ok(ids)
    }

    /// Re-parent and/or re-position a task.
    pub fn move_task(&self, input: MoveTaskInput) -> Result<TaskResult> {
        let mut conn = self.lock()?;
        let tx = conn.transaction()?;
        let mut task = get(&tx, &input.id)?;
        let new_parent = blank_to_none(input.new_parent_id);
        if let Some(p) = &new_parent {
            get(&tx, p)?;
            if is_descendant(&tx, &input.id, p)? {
                return Err(CoreError::Validation(
                    "cannot move a task under one of its own subtasks".into(),
                ));
            }
        }
        let mut key_updates = Vec::new();
        let order_key = resolve_key(
            &tx,
            new_parent.as_deref(),
            Some(input.id.as_str()),
            input.after_id.as_deref(),
            input.before_id.as_deref(),
            None,
            &mut key_updates,
        )?;
        task.parent_id = new_parent;
        task.order_key = order_key;
        let now = now_iso();
        task.updated_at = now.clone();
        tx.execute(
            "UPDATE tasks SET parent_id = ?1, order_key = ?2, updated_at = ?3 WHERE id = ?4",
            params![task.parent_id, task.order_key, task.updated_at, task.id],
        )?;
        // Moving an open task under a completed parent reopens it, like adding
        // one there does.
        let mut changed = Vec::new();
        if task.status != Status::Done {
            reopen_ancestors(&tx, &task, &now, &mut changed)?;
        }
        tx.commit()?;
        Ok(TaskResult {
            task,
            key_updates,
            changed,
        })
    }

    /// Renumber a sibling list evenly (maintenance; also triggered automatically).
    pub fn rebalance(&self, parent_id: Option<&str>) -> Result<Vec<KeyUpdate>> {
        let mut conn = self.lock()?;
        let tx = conn.transaction()?;
        let updates = rebalance(&tx, parent_id)?;
        tx.commit()?;
        Ok(updates)
    }
}

// -------------------------------------------------------------------- helpers

fn get(conn: &Connection, id: &str) -> Result<Task> {
    let sql = format!("SELECT {COLS} FROM tasks WHERE id = ?1");
    conn.query_row(&sql, [id], row_to_task)
        .optional()?
        .ok_or_else(|| CoreError::TaskNotFound(id.to_string()))
}

fn row_to_task(row: &Row) -> rusqlite::Result<Task> {
    let status: String = row.get(4)?;
    Ok(Task {
        id: row.get(0)?,
        parent_id: row.get(1)?,
        title: row.get(2)?,
        notes: row.get(3)?,
        status: Status::parse(&status),
        priority: row.get(5)?,
        due_date: row.get(6)?,
        start_date: row.get(7)?,
        estimate_minutes: row.get(8)?,
        order_key: row.get(9)?,
        created_at: row.get(10)?,
        updated_at: row.get(11)?,
        completed_at: row.get(12)?,
    })
}

fn now_iso() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

fn blank_to_none(s: Option<String>) -> Option<String> {
    s.filter(|v| !v.trim().is_empty())
}

fn validate_title(raw: &str) -> Result<String> {
    let t = raw.trim();
    if t.is_empty() {
        return Err(CoreError::Validation("title must not be empty".into()));
    }
    if t.chars().count() > 500 {
        return Err(CoreError::Validation(
            "title is too long (500 chars max)".into(),
        ));
    }
    Ok(t.to_string())
}

fn validate_priority(p: i64) -> Result<i64> {
    if (0..=3).contains(&p) {
        Ok(p)
    } else {
        Err(CoreError::Validation(format!(
            "priority must be 0..3, got {p}"
        )))
    }
}

fn validate_estimate(e: Option<i64>) -> Result<Option<i64>> {
    match e {
        Some(v) if !(0..=60 * 24 * 30).contains(&v) => {
            Err(CoreError::Validation("estimate out of range".into()))
        }
        other => Ok(other),
    }
}

fn validate_date(d: Option<String>) -> Result<Option<String>> {
    match d {
        None => Ok(None),
        Some(s) => {
            let s = s.trim();
            if s.is_empty() {
                return Ok(None);
            }
            NaiveDate::parse_from_str(s, "%Y-%m-%d")
                .map(|d| Some(d.format("%Y-%m-%d").to_string()))
                .map_err(|_| {
                    CoreError::Validation(format!("invalid date {s:?}, expected YYYY-MM-DD"))
                })
        }
    }
}

fn siblings(conn: &Connection, parent_id: Option<&str>) -> Result<Vec<(String, String)>> {
    let mut stmt = conn.prepare_cached(
        "SELECT id, order_key FROM tasks WHERE parent_id IS ?1 ORDER BY order_key",
    )?;
    let rows = stmt.query_map([parent_id], |r| {
        Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

fn descendants(conn: &Connection, id: &str) -> Result<Vec<String>> {
    let mut stmt = conn.prepare_cached(
        "WITH RECURSIVE sub(id) AS (SELECT ?1 UNION ALL SELECT t.id FROM tasks t JOIN sub s ON t.parent_id = s.id) SELECT id FROM sub",
    )?;
    let rows = stmt.query_map([id], |r| r.get::<_, String>(0))?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// Set one row's status, keeping `completed_at` stable for an already-done task.
/// Returns whether anything was written.
fn set_status(conn: &Connection, task: &mut Task, status: Status, now: &str) -> Result<bool> {
    if task.status == status {
        if status != Status::Done || task.completed_at.is_some() {
            return Ok(false);
        }
    } else {
        task.status = status;
        task.completed_at = (status == Status::Done).then(|| now.to_string());
    }
    task.updated_at = now.to_string();
    conn.execute(
        "UPDATE tasks SET status = ?1, completed_at = ?2, updated_at = ?3 WHERE id = ?4",
        params![
            task.status.as_str(),
            task.completed_at,
            task.updated_at,
            task.id
        ],
    )?;
    Ok(true)
}

/// Completing a task completes its whole subtree: checking a parent must not
/// leave stale, unchecked grandchildren behind.
fn cascade_done(conn: &Connection, task: &Task, now: &str, changed: &mut Vec<Task>) -> Result<()> {
    for id in descendants(conn, &task.id)? {
        if id == task.id {
            continue;
        }
        let mut child = get(conn, &id)?;
        if set_status(conn, &mut child, Status::Done, now)? {
            changed.push(child);
        }
    }
    Ok(())
}

/// A parent with children is complete exactly when all of them are. Walk up
/// after a child turns done, so finishing the last subtask closes the task.
fn complete_ancestors(
    conn: &Connection,
    task: &Task,
    now: &str,
    changed: &mut Vec<Task>,
) -> Result<()> {
    let mut parent_id = task.parent_id.clone();
    while let Some(pid) = parent_id {
        let mut parent = get(conn, &pid)?;
        if parent.status == Status::Done || !all_children_done(conn, &pid)? {
            break;
        }
        set_status(conn, &mut parent, Status::Done, now)?;
        changed.push(parent.clone());
        parent_id = parent.parent_id;
    }
    Ok(())
}

/// Unchecking a child undoes the completion this cascade handed to its
/// ancestors, so a done task never keeps an open subtask.
fn reopen_ancestors(
    conn: &Connection,
    task: &Task,
    now: &str,
    changed: &mut Vec<Task>,
) -> Result<()> {
    let mut parent_id = task.parent_id.clone();
    while let Some(pid) = parent_id {
        let mut parent = get(conn, &pid)?;
        if parent.status != Status::Done {
            break;
        }
        set_status(conn, &mut parent, Status::Todo, now)?;
        changed.push(parent.clone());
        parent_id = parent.parent_id;
    }
    Ok(())
}

fn all_children_done(conn: &Connection, parent_id: &str) -> Result<bool> {
    let (total, done): (i64, i64) = conn.query_row(
        "SELECT COUNT(*), COALESCE(SUM(status = 'done'), 0) FROM tasks WHERE parent_id = ?1",
        [parent_id],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    Ok(total > 0 && total == done)
}

fn is_descendant(conn: &Connection, ancestor: &str, candidate: &str) -> Result<bool> {
    let mut cur = Some(candidate.to_string());
    let mut guard = 0;
    while let Some(id) = cur {
        if id == ancestor {
            return Ok(true);
        }
        cur = conn
            .query_row("SELECT parent_id FROM tasks WHERE id = ?1", [&id], |r| {
                r.get::<_, Option<String>>(0)
            })
            .optional()?
            .flatten();
        guard += 1;
        if guard > 10_000 {
            return Err(CoreError::Validation("task tree contains a cycle".into()));
        }
    }
    Ok(false)
}

/// Lower/upper bound keys for a slot inside `sib` (already sorted, excluding `exclude`).
///
/// Mirrors `neighbours()` in `src/store/tasks.ts`: when only one anchor (`before_id` or
/// `after_id`) is supplied, the opposite bound is the adjacent sibling in `sib`, not the
/// open end of the list — otherwise inserting "before B" would jump to index 0, and
/// inserting "after A" would compute `ceiling(A.key)` and collide with the next sibling.
fn bounds(
    sib: &[(String, String)],
    exclude: Option<&str>,
    after_id: Option<&str>,
    before_id: Option<&str>,
) -> (Option<String>, Option<String>) {
    let filtered: Vec<&(String, String)> = sib
        .iter()
        .filter(|(id, _)| Some(id.as_str()) != exclude)
        .collect();
    let idx_of = |id: &str| filtered.iter().position(|(sid, _)| sid == id);
    let ai = after_id.and_then(idx_of);
    let bi = before_id.and_then(idx_of);
    if let (Some(a), Some(b)) = (ai, bi) {
        if a < b {
            return (Some(filtered[a].1.clone()), Some(filtered[b].1.clone()));
        }
    }
    if let Some(b) = bi {
        let prev = b.checked_sub(1).map(|i| filtered[i].1.clone());
        return (prev, Some(filtered[b].1.clone()));
    }
    if let Some(a) = ai {
        let next = filtered.get(a + 1).map(|(_, k)| k.clone());
        return (Some(filtered[a].1.clone()), next);
    }
    let last = filtered.last().map(|(_, k)| k.clone());
    (last, None)
}

/// Compute the ordering key for a slot, trusting a client key only when it is
/// canonical, within `MAX_KEY_LEN`, and really falls between the neighbours.
/// Rebalances the list when the key would get unreasonably long (happens after
/// a few hundred appends/prepends).
fn resolve_key(
    conn: &Connection,
    parent_id: Option<&str>,
    exclude: Option<&str>,
    after_id: Option<&str>,
    before_id: Option<&str>,
    client_key: Option<&str>,
    key_updates: &mut Vec<KeyUpdate>,
) -> Result<String> {
    let all = siblings(conn, parent_id)?;
    let (after, before) = bounds(&all, exclude, after_id, before_id);
    if let Some(k) = client_key {
        if k.len() <= ordering::MAX_KEY_LEN
            && ordering::is_between(k, after.as_deref(), before.as_deref())
        {
            return Ok(k.to_string());
        }
    }
    match ordering::between(after.as_deref(), before.as_deref()) {
        Ok(k) if k.len() <= ordering::MAX_KEY_LEN => Ok(k),
        _ => {
            let fresh = rebalance(conn, parent_id)?;
            key_updates.extend(fresh.iter().cloned());
            let sib: Vec<(String, String)> =
                fresh.into_iter().map(|u| (u.id, u.order_key)).collect();
            let (after, before) = bounds(&sib, exclude, after_id, before_id);
            ordering::between(after.as_deref(), before.as_deref()).map_err(Into::into)
        }
    }
}

fn rebalance(conn: &Connection, parent_id: Option<&str>) -> Result<Vec<KeyUpdate>> {
    let all = siblings(conn, parent_id)?;
    let keys = ordering::evenly_spaced(all.len());
    let mut updates = Vec::with_capacity(all.len());
    for ((id, old), new) in all.iter().zip(keys) {
        if old != &new {
            conn.execute(
                "UPDATE tasks SET order_key = ?1 WHERE id = ?2",
                params![new, id],
            )?;
        }
        updates.push(KeyUpdate {
            id: id.clone(),
            order_key: new,
        });
    }
    Ok(updates)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn input(title: &str) -> CreateTaskInput {
        CreateTaskInput {
            title: title.into(),
            ..Default::default()
        }
    }

    fn titles(conn: &Connection, parent: Option<&str>) -> Vec<String> {
        let mut stmt = conn
            .prepare("SELECT title FROM tasks WHERE parent_id IS ?1 ORDER BY order_key")
            .unwrap();
        stmt.query_map([parent], |r| r.get::<_, String>(0))
            .unwrap()
            .map(|r| r.unwrap())
            .collect()
    }

    #[test]
    fn create_appends_in_order() {
        let db = Db::open_in_memory().unwrap();
        for t in ["a", "b", "c"] {
            db.create_task(input(t)).unwrap();
        }
        let conn = db.lock().unwrap();
        assert_eq!(titles(&conn, None), ["a", "b", "c"]);
    }

    #[test]
    fn insert_before_and_after() {
        let db = Db::open_in_memory().unwrap();
        let a = db.create_task(input("a")).unwrap().task;
        let b = db.create_task(input("b")).unwrap().task;
        db.create_task(CreateTaskInput {
            title: "between".into(),
            after_id: Some(a.id.clone()),
            before_id: Some(b.id.clone()),
            ..Default::default()
        })
        .unwrap();
        db.create_task(CreateTaskInput {
            title: "first".into(),
            before_id: Some(a.id.clone()),
            ..Default::default()
        })
        .unwrap();
        let conn = db.lock().unwrap();
        assert_eq!(titles(&conn, None), ["first", "a", "between", "b"]);
    }

    #[test]
    fn client_key_is_accepted_only_when_valid() {
        let db = Db::open_in_memory().unwrap();
        let a = db.create_task(input("a")).unwrap().task;
        // bogus key (not between) → server recomputes
        let b = db
            .create_task(CreateTaskInput {
                title: "b".into(),
                order_key: Some("0".into()),
                ..Default::default()
            })
            .unwrap()
            .task;
        assert!(b.order_key > a.order_key);
        // valid client key → kept verbatim
        let c = db
            .create_task(CreateTaskInput {
                title: "c".into(),
                order_key: Some("X".into()),
                ..Default::default()
            })
            .unwrap()
            .task;
        assert_eq!(c.order_key, "X");
        // valid key but outside the slot (not after the last sibling) → recomputed
        let d = db
            .create_task(CreateTaskInput {
                title: "d".into(),
                order_key: Some("A".into()),
                ..Default::default()
            })
            .unwrap()
            .task;
        assert!(d.order_key > c.order_key);
    }

    #[test]
    fn move_reparents_and_rejects_cycles() {
        let db = Db::open_in_memory().unwrap();
        let a = db.create_task(input("a")).unwrap().task;
        let b = db.create_task(input("b")).unwrap().task;
        let c = db
            .create_task(CreateTaskInput {
                title: "c".into(),
                parent_id: Some(b.id.clone()),
                ..Default::default()
            })
            .unwrap()
            .task;
        let moved = db
            .move_task(MoveTaskInput {
                id: b.id.clone(),
                new_parent_id: Some(a.id.clone()),
                ..Default::default()
            })
            .unwrap()
            .task;
        assert_eq!(moved.parent_id.as_deref(), Some(a.id.as_str()));
        let err = db
            .move_task(MoveTaskInput {
                id: a.id.clone(),
                new_parent_id: Some(c.id.clone()),
                ..Default::default()
            })
            .unwrap_err();
        assert!(matches!(err, CoreError::Validation(_)));
    }

    #[test]
    fn delete_cascades() {
        let db = Db::open_in_memory().unwrap();
        let a = db.create_task(input("a")).unwrap().task;
        let b = db
            .create_task(CreateTaskInput {
                title: "b".into(),
                parent_id: Some(a.id.clone()),
                ..Default::default()
            })
            .unwrap()
            .task;
        let removed = db.delete_task(&a.id).unwrap();
        assert_eq!(removed.len(), 2);
        assert!(db.get_task(&b.id).is_err());
    }

    #[test]
    fn update_patches_and_tracks_completion() {
        let db = Db::open_in_memory().unwrap();
        let a = db.create_task(input("a")).unwrap().task;
        let done = db
            .update_task(
                &a.id,
                UpdateTaskInput {
                    status: Some(Some(Status::Done)),
                    due_date: Some(Some("2030-01-02".into())),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(done.task.status, Status::Done);
        assert!(done.task.completed_at.is_some());
        assert_eq!(done.task.due_date.as_deref(), Some("2030-01-02"));
        let cleared = db
            .update_task(
                &a.id,
                UpdateTaskInput {
                    due_date: Some(None),
                    ..Default::default()
                },
            )
            .unwrap();
        assert!(cleared.task.due_date.is_none());
        assert_eq!(cleared.task.status, Status::Done);
        assert!(db
            .update_task(
                &a.id,
                UpdateTaskInput {
                    priority: Some(Some(9)),
                    ..Default::default()
                }
            )
            .is_err());
    }

    #[test]
    fn search_finds_words_and_prefixes() {
        let db = Db::open_in_memory().unwrap();
        db.create_task(input("Write quarterly report")).unwrap();
        db.create_task(input("Buy oat milk")).unwrap();
        assert!(db.fts_enabled(), "bundled SQLite should have FTS5");
        let hits = db.search("wri", 10).unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].title, "Write quarterly report");
        assert_eq!(db.search("milk", 10).unwrap().len(), 1);
        assert_eq!(db.search("\"; --", 10).unwrap().len(), 0);
    }

    #[test]
    fn long_lists_trigger_rebalance() {
        let db = Db::open_in_memory().unwrap();
        let mut saw_rebalance = false;
        for i in 0..400 {
            let r = db.create_task(input(&format!("t{i}"))).unwrap();
            saw_rebalance |= !r.key_updates.is_empty();
        }
        assert!(saw_rebalance);
        let conn = db.lock().unwrap();
        let keys: Vec<String> = conn
            .prepare("SELECT order_key FROM tasks ORDER BY order_key")
            .unwrap()
            .query_map([], |r| r.get::<_, String>(0))
            .unwrap()
            .map(|r| r.unwrap())
            .collect();
        assert!(keys.iter().all(|k| k.len() <= ordering::MAX_KEY_LEN));
        let mut sorted = keys.clone();
        sorted.sort();
        sorted.dedup();
        assert_eq!(sorted.len(), keys.len());
    }

    #[test]
    fn single_anchor_before_and_after_respect_neighbours() {
        let db = Db::open_in_memory().unwrap();
        let a = db.create_task(input("a")).unwrap().task;
        let b = db.create_task(input("b")).unwrap().task;
        let c = db.create_task(input("c")).unwrap().task;

        // Only `before_id` on a middle sibling must land between `a` and `b`, not at index 0.
        let before_b = db
            .create_task(CreateTaskInput {
                title: "before_b".into(),
                before_id: Some(b.id.clone()),
                ..Default::default()
            })
            .unwrap()
            .task;
        // Only `after_id` on a non-last sibling must land between `b` and `c` without colliding with `c`.
        let after_b = db
            .create_task(CreateTaskInput {
                title: "after_b".into(),
                after_id: Some(b.id.clone()),
                ..Default::default()
            })
            .unwrap()
            .task;
        assert_ne!(after_b.order_key, c.order_key);
        assert!(a.order_key < before_b.order_key && before_b.order_key < b.order_key);
        assert!(b.order_key < after_b.order_key && after_b.order_key < c.order_key);

        // Move `c` before `b` using only `before_id`: must land between `before_b` and `b`.
        db.move_task(MoveTaskInput {
            id: c.id.clone(),
            new_parent_id: None,
            before_id: Some(b.id.clone()),
            after_id: None,
        })
        .unwrap();
        let conn = db.lock().unwrap();
        assert_eq!(titles(&conn, None), ["a", "before_b", "c", "b", "after_b"]);
    }

    #[test]
    fn overlong_client_key_triggers_rebalance() {
        let db = Db::open_in_memory().unwrap();
        db.create_task(input("a")).unwrap();
        let long_key = format!("V{}", "U".repeat(ordering::MAX_KEY_LEN + 2));
        let res = db
            .create_task(CreateTaskInput {
                title: "b".into(),
                order_key: Some(long_key),
                ..Default::default()
            })
            .unwrap();
        assert!(res.task.order_key.len() <= ordering::MAX_KEY_LEN);
    }

    #[test]
    fn normalizes_dates_and_preserves_completed_at() {
        let db = Db::open_in_memory().unwrap();
        let a = db
            .create_task(CreateTaskInput {
                title: "a".into(),
                due_date: Some("2026-1-5".into()),
                status: Some(Status::Done),
                ..Default::default()
            })
            .unwrap()
            .task;
        assert_eq!(a.due_date.as_deref(), Some("2026-01-05"));
        let first_done = a.completed_at.clone().unwrap();
        let same = db
            .update_task(
                &a.id,
                UpdateTaskInput {
                    status: Some(Some(Status::Done)),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(same.task.completed_at.as_deref(), Some(first_done.as_str()));
    }

    #[test]
    fn completion_cascades_down_and_up() {
        let db = Db::open_in_memory().unwrap();
        let parent = db.create_task(input("parent")).unwrap().task;
        let child = |title: &str, parent_id: &str| CreateTaskInput {
            title: title.into(),
            parent_id: Some(parent_id.to_string()),
            ..Default::default()
        };
        let a = db.create_task(child("a", &parent.id)).unwrap().task;
        let b = db.create_task(child("b", &parent.id)).unwrap().task;
        let aa = db.create_task(child("a.1", &a.id)).unwrap().task;
        let set = |status: Status| UpdateTaskInput {
            status: Some(Some(status)),
            ..Default::default()
        };

        // Completing a closes its own subtree but not the parent: b is open.
        let r = db.update_task(&a.id, set(Status::Done)).unwrap();
        assert_eq!(r.task.status, Status::Done);
        assert_eq!(db.get_task(&aa.id).unwrap().status, Status::Done);
        assert!(r.changed.iter().any(|t| t.id == aa.id));
        assert_eq!(db.get_task(&parent.id).unwrap().status, Status::Todo);

        // Completing the last open child completes the parent.
        let r = db.update_task(&b.id, set(Status::Done)).unwrap();
        let p = db.get_task(&parent.id).unwrap();
        assert_eq!(p.status, Status::Done);
        assert!(p.completed_at.is_some());
        assert!(r.changed.iter().any(|t| t.id == parent.id));

        // Unchecking a child reopens the parent that completion closed.
        let r = db.update_task(&b.id, set(Status::Todo)).unwrap();
        let p = db.get_task(&parent.id).unwrap();
        assert_eq!(p.status, Status::Todo);
        assert!(p.completed_at.is_none());
        assert!(r.changed.iter().any(|t| t.id == parent.id));

        // Completing the parent completes every descendant; unchecking it
        // leaves the children's own progress alone.
        db.update_task(&parent.id, set(Status::Done)).unwrap();
        for id in [&a.id, &b.id, &aa.id] {
            assert_eq!(db.get_task(id).unwrap().status, Status::Done);
        }
        db.update_task(&parent.id, set(Status::Todo)).unwrap();
        assert_eq!(db.get_task(&b.id).unwrap().status, Status::Done);

        // Adding or moving an open task under a completed parent reopens it, so
        // a done parent never sits above an open subtask.
        db.update_task(&parent.id, set(Status::Done)).unwrap();
        let late = db.create_task(child("late", &parent.id)).unwrap();
        assert_eq!(db.get_task(&parent.id).unwrap().status, Status::Todo);
        assert!(late.changed.iter().any(|t| t.id == parent.id));

        db.update_task(&parent.id, set(Status::Done)).unwrap();
        let stray = db.create_task(input("stray")).unwrap().task;
        let moved = db
            .move_task(MoveTaskInput {
                id: stray.id,
                new_parent_id: Some(parent.id.clone()),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(db.get_task(&parent.id).unwrap().status, Status::Todo);
        assert!(moved.changed.iter().any(|t| t.id == parent.id));
    }
}
