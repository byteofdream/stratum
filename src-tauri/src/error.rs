use serde::Serialize;
use std::fmt;

/// Error type returned by every STRATUM command.
///
/// Tauri serializes command errors to the webview. A stable `code` lets the
/// frontend react to specific failures (for example `path.outside_workspace`)
/// without parsing human-readable text, while `message` is safe to display.
#[derive(Debug, Clone, Serialize)]
pub struct ApiError {
    pub code: String,
    pub message: String,
}

impl ApiError {
    pub fn new(code: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
        }
    }
}

impl fmt::Display for ApiError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}: {}", self.code, self.message)
    }
}

impl std::error::Error for ApiError {}

impl From<std::io::Error> for ApiError {
    fn from(error: std::io::Error) -> Self {
        let code = match error.kind() {
            std::io::ErrorKind::NotFound => "fs.not_found",
            std::io::ErrorKind::PermissionDenied => "fs.permission_denied",
            std::io::ErrorKind::AlreadyExists => "fs.already_exists",
            _ => "fs.error",
        };
        ApiError::new(code, error.to_string())
    }
}

impl From<rusqlite::Error> for ApiError {
    fn from(error: rusqlite::Error) -> Self {
        ApiError::new("storage.error", error.to_string())
    }
}

impl From<serde_json::Error> for ApiError {
    fn from(error: serde_json::Error) -> Self {
        ApiError::new("json.error", error.to_string())
    }
}

pub type ApiResult<T> = Result<T, ApiError>;
