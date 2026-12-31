//! Tauri command surface. Commands stay thin: they validate arguments and
//! delegate to the focused backend modules.

use crate::error::ApiResult;
use crate::filesystem::{self, DirEntryDto, FileContentDto, FileEntryDto};
use crate::git::{self, GitStatus};
use crate::search::{self, ReplaceResponse, SearchOptions, SearchResponse};
use crate::storage::{ConfigLoadResult, RecentFileDto, RecentProjectDto, Storage};
use crate::terminal::{self, ShellProfile, TerminalManager};
use crate::window_state::{self, WindowState};
use crate::workspace::{self, WorkspaceData};
use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, State};

// ---------------------------------------------------------------------------
// Filesystem
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn list_directory(
    root: String,
    dir: String,
    show_hidden: bool,
    excludes: Vec<String>,
) -> ApiResult<Vec<DirEntryDto>> {
    filesystem::list_directory(&root, &dir, show_hidden, &excludes)
}

#[tauri::command]
pub fn list_workspace_files(
    root: String,
    show_hidden: bool,
    excludes: Vec<String>,
    limit: Option<usize>,
) -> ApiResult<Vec<FileEntryDto>> {
    filesystem::list_workspace_files(&root, show_hidden, &excludes, limit.unwrap_or(8000))
}

#[tauri::command]
pub fn read_file(root: String, path: String) -> ApiResult<FileContentDto> {
    filesystem::read_file(&root, &path)
}

#[tauri::command]
pub fn write_file(root: String, path: String, content: String) -> ApiResult<FileContentDto> {
    filesystem::write_file(&root, &path, &content)
}

#[tauri::command]
pub fn create_file(root: String, parent: String, name: String) -> ApiResult<DirEntryDto> {
    filesystem::create_file(&root, &parent, &name)
}

#[tauri::command]
pub fn create_dir(root: String, parent: String, name: String) -> ApiResult<DirEntryDto> {
    filesystem::create_dir(&root, &parent, &name)
}

#[tauri::command]
pub fn rename_path(root: String, path: String, new_name: String) -> ApiResult<String> {
    filesystem::rename_path(&root, &path, &new_name)
}

#[tauri::command]
pub fn delete_path(root: String, path: String) -> ApiResult<()> {
    filesystem::delete_path(&root, &path)
}

#[tauri::command]
pub fn copy_path(root: String, source: String, dest_dir: String) -> ApiResult<String> {
    filesystem::copy_path(&root, &source, &dest_dir)
}

#[tauri::command]
pub fn move_path(root: String, source: String, dest_dir: String) -> ApiResult<String> {
    filesystem::move_path(&root, &source, &dest_dir)
}

#[tauri::command]
pub fn read_file_base64(root: String, path: String) -> ApiResult<String> {
    filesystem::read_file_base64(&root, &path)
}

// ---------------------------------------------------------------------------
// Workspace
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn workspace_open(root: String) -> ApiResult<WorkspaceData> {
    workspace::init_workspace(&root)
}

#[tauri::command]
pub fn workspace_save(root: String, name: String, value: Value) -> ApiResult<()> {
    workspace::save_workspace_file(&root, &name, &value)
}

#[tauri::command]
pub fn create_project(parent_dir: String, name: String, template: String) -> ApiResult<WorkspaceData> {
    workspace::create_project(&parent_dir, &name, &template)
}

// ---------------------------------------------------------------------------
// Storage: JSON config + SQLite recents
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn load_app_config(storage: State<'_, Storage>) -> ApiResult<ConfigLoadResult> {
    storage.load_config()
}

#[tauri::command]
pub fn save_app_config(storage: State<'_, Storage>, config: Value) -> ApiResult<()> {
    storage.save_config(&config)
}

#[tauri::command]
pub fn recent_projects_list(storage: State<'_, Storage>) -> ApiResult<Vec<RecentProjectDto>> {
    storage.recent_projects()
}

#[tauri::command]
pub fn recent_projects_touch(storage: State<'_, Storage>, path: String, name: String) -> ApiResult<()> {
    let root = filesystem::canonical_root(&path)?;
    storage.touch_project(&root.to_string_lossy(), &name)
}

#[tauri::command]
pub fn recent_projects_remove(storage: State<'_, Storage>, path: String) -> ApiResult<()> {
    storage.remove_project(&path)
}

#[tauri::command]
pub fn recent_projects_pin(
    storage: State<'_, Storage>,
    path: String,
    pinned: bool,
) -> ApiResult<()> {
    storage.set_project_pinned(&path, pinned)
}

#[tauri::command]
pub fn recent_files_add(
    storage: State<'_, Storage>,
    project_path: String,
    file_path: String,
) -> ApiResult<()> {
    storage.touch_recent_file(&project_path, &file_path)
}

#[tauri::command]
pub fn recent_files_list(
    storage: State<'_, Storage>,
    project_path: String,
) -> ApiResult<Vec<RecentFileDto>> {
    storage.recent_files(&project_path)
}

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn search_project(
    root: String,
    query: String,
    options: Option<SearchOptions>,
) -> ApiResult<SearchResponse> {
    search::search_project(&root, &query, &options.unwrap_or_default())
}

#[tauri::command]
pub fn replace_in_files(
    root: String,
    query: String,
    replacement: String,
    options: Option<SearchOptions>,
) -> ApiResult<ReplaceResponse> {
    search::replace_in_files(&root, &query, &replacement, &options.unwrap_or_default())
}

// ---------------------------------------------------------------------------
// Git (read-only in 0.4)
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn git_status(root: String) -> ApiResult<GitStatus> {
    git::status(&root)
}

// ---------------------------------------------------------------------------
// Terminal
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn terminal_shells() -> Vec<ShellProfile> {
    terminal::command_shells()
}

#[tauri::command]
pub fn terminal_create(
    app: AppHandle,
    manager: State<'_, TerminalManager>,
    id: String,
    shell: String,
    cwd: Option<String>,
    cols: u16,
    rows: u16,
) -> ApiResult<()> {
    terminal::command_create(app, manager, id, shell, cwd, cols, rows)
}

#[tauri::command]
pub fn terminal_write(
    manager: State<'_, TerminalManager>,
    id: String,
    data: String,
) -> ApiResult<()> {
    terminal::command_write(manager, id, data)
}

#[tauri::command]
pub fn terminal_resize(
    manager: State<'_, TerminalManager>,
    id: String,
    cols: u16,
    rows: u16,
) -> ApiResult<()> {
    terminal::command_resize(manager, id, cols, rows)
}

#[tauri::command]
pub fn terminal_kill(manager: State<'_, TerminalManager>, id: String) -> ApiResult<()> {
    terminal::command_kill(manager, id)
}

#[tauri::command]
pub fn terminal_kill_all(manager: State<'_, TerminalManager>) -> ApiResult<()> {
    terminal::command_kill_all(manager)
}

// ---------------------------------------------------------------------------
// Window state + app info
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn save_window_state(storage: State<'_, Storage>, state: WindowState) -> ApiResult<()> {
    window_state::save(storage.config_dir(), &state)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    pub name: &'static str,
    pub version: &'static str,
    pub platform: &'static str,
    pub arch: &'static str,
    pub config_dir: String,
}

#[tauri::command]
pub fn app_info(storage: State<'_, Storage>) -> AppInfo {
    AppInfo {
        name: "STRATUM",
        version: env!("CARGO_PKG_VERSION"),
        platform: std::env::consts::OS,
        arch: std::env::consts::ARCH,
        config_dir: storage.config_dir().to_string_lossy().into_owned(),
    }
}
