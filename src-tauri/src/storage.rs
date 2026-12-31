//! Hybrid persistence.
//!
//! * SQLite (`stratum.db`, WAL) stores recent projects, recent files and
//!   future action history. Schema changes go through versioned migrations.
//! * JSON (`config.json`) stores global application settings.
//!
//! Project source files never live in the database. A corrupt JSON config is
//! preserved as a timestamped backup and the app falls back to defaults.

use crate::error::{ApiError, ApiResult};
use rusqlite::{params, Connection};
use serde::Serialize;
use serde_json::Value;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager};

const MIGRATIONS: &[(i64, &str)] = &[(
    1,
    r#"
    CREATE TABLE recent_projects (
        id             INTEGER PRIMARY KEY AUTOINCREMENT,
        path           TEXT NOT NULL UNIQUE,
        name           TEXT NOT NULL,
        last_opened_at INTEGER NOT NULL,
        pinned         INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX idx_recent_projects_opened ON recent_projects(last_opened_at DESC);

    CREATE TABLE recent_files (
        id           INTEGER PRIMARY KEY AUTOINCREMENT,
        project_path TEXT NOT NULL,
        file_path    TEXT NOT NULL,
        opened_at    INTEGER NOT NULL,
        UNIQUE(project_path, file_path)
    );
    CREATE INDEX idx_recent_files_project ON recent_files(project_path, opened_at DESC);

    CREATE TABLE action_log (
        id        INTEGER PRIMARY KEY AUTOINCREMENT,
        action    TEXT NOT NULL,
        payload   TEXT,
        created_at INTEGER NOT NULL
    );

    CREATE TABLE app_meta (
        key   TEXT PRIMARY KEY,
        value TEXT NOT NULL
    );
    "#,
)];

pub struct Storage {
    db: Mutex<Connection>,
    config_dir: PathBuf,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecentProjectDto {
    pub id: i64,
    pub path: String,
    pub name: String,
    pub last_opened_at: i64,
    pub pinned: bool,
    pub exists: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecentFileDto {
    pub path: String,
    pub opened_at: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfigLoadResult {
    pub config: Option<Value>,
    pub warning: Option<String>,
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|value| value.as_millis() as i64)
        .unwrap_or(0)
}

fn run_migrations(connection: &mut Connection) -> ApiResult<()> {
    connection.execute_batch(
        "CREATE TABLE IF NOT EXISTS schema_migrations (
            version    INTEGER PRIMARY KEY,
            applied_at INTEGER NOT NULL
        );",
    )?;

    let mut applied = Vec::new();
    {
        let mut statement = connection.prepare("SELECT version FROM schema_migrations")?;
        let rows = statement.query_map([], |row| row.get::<_, i64>(0))?;
        for row in rows {
            applied.push(row?);
        }
    }

    for (version, sql) in MIGRATIONS {
        if applied.contains(version) {
            continue;
        }
        let transaction = connection.transaction()?;
        transaction.execute_batch(sql)?;
        transaction.execute(
            "INSERT INTO schema_migrations (version, applied_at) VALUES (?1, ?2)",
            params![version, now_ms()],
        )?;
        transaction.commit()?;
    }
    Ok(())
}

impl Storage {
    pub fn init(app: &AppHandle) -> ApiResult<Self> {
        let config_dir = app
            .path()
            .app_data_dir()
            .map_err(|error| ApiError::new("storage.path", error.to_string()))?;
        fs::create_dir_all(&config_dir)?;

        let mut connection = Connection::open(config_dir.join("stratum.db"))?;
        connection.pragma_update(None, "journal_mode", "WAL")?;
        connection.pragma_update(None, "foreign_keys", "ON")?;
        run_migrations(&mut connection)?;

        Ok(Self {
            db: Mutex::new(connection),
            config_dir,
        })
    }

    pub fn config_dir(&self) -> &Path {
        &self.config_dir
    }

    fn db(&self) -> ApiResult<std::sync::MutexGuard<'_, Connection>> {
        self.db
            .lock()
            .map_err(|_| ApiError::new("storage.lock", "The local database is busy."))
    }

    pub fn recent_projects(&self) -> ApiResult<Vec<RecentProjectDto>> {
        let db = self.db()?;
        let mut statement = db.prepare(
            "SELECT id, path, name, last_opened_at, pinned
             FROM recent_projects
             ORDER BY pinned DESC, last_opened_at DESC
             LIMIT 50",
        )?;
        let rows = statement.query_map([], |row| {
            let path: String = row.get(1)?;
            Ok(RecentProjectDto {
                id: row.get(0)?,
                exists: Path::new(&path).is_dir(),
                path,
                name: row.get(2)?,
                last_opened_at: row.get(3)?,
                pinned: row.get::<_, i64>(4)? != 0,
            })
        })?;
        let mut result = Vec::new();
        for row in rows {
            result.push(row?);
        }
        Ok(result)
    }

    pub fn touch_project(&self, project_path: &str, name: &str) -> ApiResult<()> {
        let db = self.db()?;
        db.execute(
            "INSERT INTO recent_projects (path, name, last_opened_at)
             VALUES (?1, ?2, ?3)
             ON CONFLICT(path) DO UPDATE SET
                 name = excluded.name,
                 last_opened_at = excluded.last_opened_at",
            params![project_path, name, now_ms()],
        )?;
        db.execute(
            "DELETE FROM recent_projects
             WHERE pinned = 0 AND id NOT IN (
                 SELECT id FROM recent_projects ORDER BY pinned DESC, last_opened_at DESC LIMIT 60
             )",
            [],
        )?;
        Ok(())
    }

    pub fn remove_project(&self, project_path: &str) -> ApiResult<()> {
        let db = self.db()?;
        db.execute(
            "DELETE FROM recent_projects WHERE path = ?1",
            params![project_path],
        )?;
        db.execute(
            "DELETE FROM recent_files WHERE project_path = ?1",
            params![project_path],
        )?;
        Ok(())
    }

    pub fn set_project_pinned(&self, project_path: &str, pinned: bool) -> ApiResult<()> {
        let db = self.db()?;
        db.execute(
            "UPDATE recent_projects SET pinned = ?2 WHERE path = ?1",
            params![project_path, if pinned { 1 } else { 0 }],
        )?;
        Ok(())
    }

    pub fn touch_recent_file(&self, project_path: &str, file_path: &str) -> ApiResult<()> {
        let db = self.db()?;
        db.execute(
            "INSERT INTO recent_files (project_path, file_path, opened_at)
             VALUES (?1, ?2, ?3)
             ON CONFLICT(project_path, file_path) DO UPDATE SET opened_at = excluded.opened_at",
            params![project_path, file_path, now_ms()],
        )?;
        db.execute(
            "DELETE FROM recent_files
             WHERE project_path = ?1 AND id NOT IN (
                 SELECT id FROM recent_files WHERE project_path = ?1 ORDER BY opened_at DESC LIMIT 30
             )",
            params![project_path],
        )?;
        Ok(())
    }

    pub fn recent_files(&self, project_path: &str) -> ApiResult<Vec<RecentFileDto>> {
        let db = self.db()?;
        let mut statement = db.prepare(
            "SELECT file_path, opened_at FROM recent_files
             WHERE project_path = ?1 ORDER BY opened_at DESC LIMIT 30",
        )?;
        let rows = statement.query_map(params![project_path], |row| {
            Ok(RecentFileDto {
                path: row.get(0)?,
                opened_at: row.get(1)?,
            })
        })?;
        let mut result = Vec::new();
        for row in rows {
            result.push(row?);
        }
        Ok(result)
    }

    pub fn load_config(&self) -> ApiResult<ConfigLoadResult> {
        let path = self.config_dir.join("config.json");
        if !path.exists() {
            return Ok(ConfigLoadResult {
                config: None,
                warning: None,
            });
        }
        let raw = fs::read_to_string(&path)?;
        match serde_json::from_str::<Value>(&raw) {
            Ok(value) if value.is_object() => Ok(ConfigLoadResult {
                config: Some(value),
                warning: None,
            }),
            Ok(_) => {
                let backup = self.backup_corrupt(&path)?;
                Ok(ConfigLoadResult {
                    config: None,
                    warning: Some(format!(
                        "config.json did not contain a JSON object. A backup was saved to {backup}."
                    )),
                })
            }
            Err(error) => {
                let backup = self.backup_corrupt(&path)?;
                Ok(ConfigLoadResult {
                    config: None,
                    warning: Some(format!(
                        "config.json was damaged ({error}). Defaults were restored; the damaged file is kept at {backup}."
                    )),
                })
            }
        }
    }

    fn backup_corrupt(&self, path: &Path) -> ApiResult<String> {
        let backup = self
            .config_dir
            .join(format!("config.corrupt-{}.json", now_ms()));
        fs::rename(path, &backup)?;
        Ok(backup.to_string_lossy().into_owned())
    }

    pub fn save_config(&self, config: &Value) -> ApiResult<()> {
        if !config.is_object() {
            return Err(ApiError::new(
                "config.invalid",
                "Application configuration must be a JSON object.",
            ));
        }
        let bytes = serde_json::to_vec_pretty(config)?;
        write_atomic(&self.config_dir.join("config.json"), &bytes)
    }
}

pub fn write_atomic(target: &Path, bytes: &[u8]) -> ApiResult<()> {
    let parent = target.parent().ok_or_else(|| {
        ApiError::new("path.invalid", "The destination path has no parent folder.")
    })?;
    fs::create_dir_all(parent)?;
    let file_name = target
        .file_name()
        .map(|value| value.to_string_lossy().into_owned())
        .unwrap_or_else(|| "file".into());
    let temp = parent.join(format!(
        ".{file_name}.stratum-{}-{}.tmp",
        std::process::id(),
        now_ms()
    ));

    let result = (|| -> std::io::Result<()> {
        let mut file = OpenOptions::new().write(true).create_new(true).open(&temp)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        Ok(())
    })();
    if let Err(error) = result {
        let _ = fs::remove_file(&temp);
        return Err(ApiError::from(error));
    }
    if let Err(error) = fs::rename(&temp, target) {
        let _ = fs::remove_file(&temp);
        return Err(ApiError::new(
            "fs.write_failed",
            format!("Could not replace the destination file: {error}"),
        ));
    }
    Ok(())
}
