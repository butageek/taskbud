use serde::{Deserialize, Deserializer, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Status {
    #[default]
    Todo,
    InProgress,
    Done,
}

impl Status {
    pub const ALL: [Status; 3] = [Status::Todo, Status::InProgress, Status::Done];

    pub fn as_str(&self) -> &'static str {
        match self {
            Status::Todo => "todo",
            Status::InProgress => "in_progress",
            Status::Done => "done",
        }
    }

    pub fn parse(s: &str) -> Status {
        match s {
            "in_progress" => Status::InProgress,
            "done" => Status::Done,
            _ => Status::Todo,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Task {
    pub id: String,
    pub parent_id: Option<String>,
    pub title: String,
    pub notes: String,
    pub status: Status,
    /// 0 = none, 1 = low, 2 = medium, 3 = high
    pub priority: i64,
    /// `YYYY-MM-DD`
    pub due_date: Option<String>,
    /// `YYYY-MM-DD`
    pub start_date: Option<String>,
    pub estimate_minutes: Option<i64>,
    pub order_key: String,
    pub created_at: String,
    pub updated_at: String,
    pub completed_at: Option<String>,
}

/// Serde helper: distinguish "field absent" (`None`) from "field present but null"
/// (`Some(None)`) so a patch can clear a value.
fn double_option<'de, T, D>(de: D) -> Result<Option<Option<T>>, D::Error>
where
    T: Deserialize<'de>,
    D: Deserializer<'de>,
{
    Option::<T>::deserialize(de).map(Some)
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct CreateTaskInput {
    /// Optional client-generated id (lets the UI insert optimistically).
    pub id: Option<String>,
    pub parent_id: Option<String>,
    pub title: String,
    pub notes: Option<String>,
    pub status: Option<Status>,
    pub priority: Option<i64>,
    pub due_date: Option<String>,
    pub start_date: Option<String>,
    pub estimate_minutes: Option<i64>,
    /// Optional client-computed ordering key; validated against the real neighbours.
    pub order_key: Option<String>,
    /// Place the new task before this sibling.
    pub before_id: Option<String>,
    /// Place the new task after this sibling.
    pub after_id: Option<String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct UpdateTaskInput {
    #[serde(deserialize_with = "double_option")]
    pub title: Option<Option<String>>,
    #[serde(deserialize_with = "double_option")]
    pub notes: Option<Option<String>>,
    #[serde(deserialize_with = "double_option")]
    pub status: Option<Option<Status>>,
    #[serde(deserialize_with = "double_option")]
    pub priority: Option<Option<i64>>,
    #[serde(deserialize_with = "double_option")]
    pub due_date: Option<Option<String>>,
    #[serde(deserialize_with = "double_option")]
    pub start_date: Option<Option<String>>,
    #[serde(deserialize_with = "double_option")]
    pub estimate_minutes: Option<Option<i64>>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct MoveTaskInput {
    pub id: String,
    /// `None` = root level.
    pub new_parent_id: Option<String>,
    pub before_id: Option<String>,
    pub after_id: Option<String>,
}

/// An ordering key that changed as a side effect (rebalance).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KeyUpdate {
    pub id: String,
    pub order_key: String,
}

/// Returned by mutating commands so the UI store can reconcile in one round trip.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskResult {
    pub task: Task,
    #[serde(default)]
    pub key_updates: Vec<KeyUpdate>,
    /// Ancestors reopened because an open task arrived under a done parent.
    #[serde(default)]
    pub changed: Vec<Task>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateTaskResult {
    pub task: Task,
    /// Other tasks whose status changed as a side effect: a completed parent's
    /// descendants, or ancestors that became/stopped being complete.
    #[serde(default)]
    pub changed: Vec<Task>,
}

impl TaskResult {
    pub fn just(task: Task) -> Self {
        Self {
            task,
            key_updates: Vec::new(),
            changed: Vec::new(),
        }
    }
}
