use serde::Serialize;

#[derive(Debug, thiserror::Error)]
pub enum CoreError {
    #[error(transparent)]
    Db(#[from] rusqlite::Error),
    #[error(transparent)]
    Order(#[from] crate::ordering::OrderError),
    #[error(transparent)]
    Json(#[from] serde_json::Error),
    #[error(transparent)]
    Io(#[from] std::io::Error),
    #[error("task {0} not found")]
    TaskNotFound(String),
    #[error("{0}")]
    Validation(String),
    #[error("{0}")]
    Llm(String),
    #[error("credential store: {0}")]
    Keyring(String),
    #[error("update: {0}")]
    Update(String),
    #[error("database mutex poisoned")]
    Poisoned,
}

impl CoreError {
    /// Map `QueryReturnedNoRows` to `TaskNotFound`.
    pub fn not_found(self, id: &str) -> Self {
        match self {
            CoreError::Db(rusqlite::Error::QueryReturnedNoRows) => {
                CoreError::TaskNotFound(id.to_string())
            }
            other => other,
        }
    }
}

impl Serialize for CoreError {
    fn serialize<S: serde::Serializer>(
        &self,
        serializer: S,
    ) -> std::result::Result<S::Ok, S::Error> {
        serializer.serialize_str(&self.to_string())
    }
}

pub type Result<T> = std::result::Result<T, CoreError>;
