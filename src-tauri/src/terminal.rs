//! Real pseudo-terminal sessions backed by portable-pty.
//!
//! The webview never chooses an executable: it requests a shell profile id
//! (`powershell`, `cmd`, `bash`, `zsh`), and the backend resolves that id to a
//! fixed executable. Output is emitted as base64 chunks so UTF-8 sequences
//! split across read boundaries are never corrupted.

use crate::error::{ApiError, ApiResult};
use crate::filesystem::canonical_root;
use base64::Engine;
use portable_pty::{native_pty_system, Child, CommandBuilder, MasterPty, PtySize};
use serde::Serialize;
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::thread;
use tauri::{AppHandle, Emitter, Manager, State};

const MAX_INPUT_CHUNK: usize = 64 * 1024;

#[derive(Default)]
pub struct TerminalManager {
    sessions: Mutex<HashMap<String, TerminalSession>>,
    next_token: AtomicU64,
}

struct TerminalSession {
    token: u64,
    _master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    child: Box<dyn Child + Send + Sync>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShellProfile {
    pub id: String,
    pub label: String,
    pub available: bool,
    pub default: bool,
}

#[derive(Debug, Clone, Serialize)]
struct TerminalOutputEvent {
    id: String,
    data: String,
}

#[derive(Debug, Clone, Serialize)]
struct TerminalExitEvent {
    id: String,
}

struct ShellSpec {
    id: &'static str,
    program: PathBuf,
    args: Vec<&'static str>,
}

fn executable_in_path(name: &str) -> Option<PathBuf> {
    let path = std::env::var_os("PATH")?;
    for directory in std::env::split_paths(&path) {
        let candidate = directory.join(name);
        if candidate.is_file() {
            return Some(candidate);
        }
        #[cfg(windows)]
        {
            let with_extension = directory.join(format!("{name}.exe"));
            if with_extension.is_file() {
                return Some(with_extension);
            }
        }
    }
    None
}

fn first_existing(candidates: &[&str]) -> Option<PathBuf> {
    candidates
        .iter()
        .map(PathBuf::from)
        .find(|candidate| candidate.is_file())
}

#[cfg(windows)]
fn shell_catalog() -> Vec<ShellSpec> {
    vec![
        ShellSpec {
            id: "powershell",
            program: executable_in_path("powershell")
                .unwrap_or_else(|| PathBuf::from("powershell.exe")),
            args: vec!["-NoLogo"],
        },
        ShellSpec {
            id: "cmd",
            program: executable_in_path("cmd").unwrap_or_else(|| PathBuf::from("cmd.exe")),
            args: vec![],
        },
    ]
}

#[cfg(not(windows))]
fn shell_catalog() -> Vec<ShellSpec> {
    let mut catalog = Vec::new();
    if let Some(program) = first_existing(&[
        "/bin/bash",
        "/usr/bin/bash",
        "/usr/local/bin/bash",
        "/opt/homebrew/bin/bash",
    ]) {
        catalog.push(ShellSpec {
            id: "bash",
            program,
            args: vec!["--login"],
        });
    }
    if let Some(program) = first_existing(&[
        "/bin/zsh",
        "/usr/bin/zsh",
        "/usr/local/bin/zsh",
        "/opt/homebrew/bin/zsh",
    ]) {
        catalog.push(ShellSpec {
            id: "zsh",
            program,
            args: vec!["-l"],
        });
    }
    catalog
}

fn label_for(id: &str) -> &'static str {
    match id {
        "powershell" => "PowerShell",
        "cmd" => "Command Prompt",
        "bash" => "Bash",
        "zsh" => "Zsh",
        _ => "Shell",
    }
}

pub fn available_shells() -> Vec<ShellProfile> {
    let catalog = shell_catalog();
    let default_id = catalog.first().map(|shell| shell.id);
    catalog
        .into_iter()
        .map(|shell| ShellProfile {
            id: shell.id.to_string(),
            label: label_for(shell.id).to_string(),
            available: true,
            default: Some(shell.id) == default_id,
        })
        .collect()
}

fn resolve_shell(requested: &str) -> ApiResult<ShellSpec> {
    let catalog = shell_catalog();
    let shell = if requested.is_empty() || requested == "default" {
        catalog.into_iter().next()
    } else {
        catalog.into_iter().find(|shell| shell.id == requested)
    };
    shell.ok_or_else(|| {
        ApiError::new(
            "terminal.shell_unavailable",
            "The requested shell is not installed on this system.",
        )
    })
}

fn default_cwd() -> PathBuf {
    #[cfg(windows)]
    let home = std::env::var_os("USERPROFILE");
    #[cfg(not(windows))]
    let home = std::env::var_os("HOME");
    home.map(PathBuf::from)
        .filter(|path| path.is_dir())
        .unwrap_or_else(|| PathBuf::from("."))
}

fn resolve_cwd(cwd: Option<&str>) -> ApiResult<PathBuf> {
    match cwd {
        Some(path) if !path.is_empty() => {
            let root = canonical_root(path)?;
            Ok(root)
        }
        _ => Ok(default_cwd()),
    }
}

impl TerminalManager {
    fn remove_if_token(&self, id: &str, token: u64) -> bool {
        if let Ok(mut sessions) = self.sessions.lock() {
            let matches = sessions
                .get(id)
                .map(|session| session.token == token)
                .unwrap_or(false);
            if matches {
                sessions.remove(id);
                return true;
            }
        }
        false
    }

    pub fn create(
        &self,
        app: AppHandle,
        id: String,
        shell_id: &str,
        cwd: Option<&str>,
        cols: u16,
        rows: u16,
    ) -> ApiResult<()> {
        if id.trim().is_empty() || id.len() > 80 {
            return Err(ApiError::new(
                "terminal.invalid_id",
                "Invalid terminal session id.",
            ));
        }
        let shell = resolve_shell(shell_id)?;
        let cwd = resolve_cwd(cwd)?;
        let size = PtySize {
            rows: rows.clamp(1, 500),
            cols: cols.clamp(2, 600),
            pixel_width: 0,
            pixel_height: 0,
        };

        let pty_system = native_pty_system();
        let pair = pty_system.openpty(size).map_err(|error| {
            ApiError::new(
                "terminal.pty_failed",
                format!("Could not open a pseudo-terminal: {error}"),
            )
        })?;

        let mut command = CommandBuilder::new(&shell.program);
        for arg in &shell.args {
            command.arg(arg);
        }
        command.cwd(&cwd);
        command.env("TERM", "xterm-256color");
        command.env("COLORTERM", "truecolor");
        command.env("STRATUM_TERMINAL", "1");
        command.env("TERM_PROGRAM", "STRATUM");

        let child = pair.slave.spawn_command(command).map_err(|error| {
            ApiError::new(
                "terminal.spawn_failed",
                format!("Could not start {}: {error}", label_for(shell.id)),
            )
        })?;
        // The slave handle is no longer needed once the child owns it.
        drop(pair.slave);

        let mut reader = pair.master.try_clone_reader().map_err(|error| {
            ApiError::new(
                "terminal.io_failed",
                format!("Could not read from the terminal: {error}"),
            )
        })?;
        let writer = pair.master.take_writer().map_err(|error| {
            ApiError::new(
                "terminal.io_failed",
                format!("Could not write to the terminal: {error}"),
            )
        })?;

        let token = self.next_token.fetch_add(1, Ordering::Relaxed) + 1;
        {
            let mut sessions = self.sessions.lock().map_err(|_| {
                ApiError::new("terminal.lock", "The terminal manager is unavailable.")
            })?;
            if sessions.contains_key(&id) {
                return Err(ApiError::new(
                    "terminal.already_exists",
                    "A terminal with this id is already running.",
                ));
            }
            sessions.insert(
                id.clone(),
                TerminalSession {
                    token,
                    _master: pair.master,
                    writer,
                    child,
                },
            );
        }

        let thread_app = app.clone();
        let thread_id = id.clone();
        thread::Builder::new()
            .name(format!("stratum-pty-{id}"))
            .spawn(move || {
                let mut buffer = [0u8; 16 * 1024];
                loop {
                    match reader.read(&mut buffer) {
                        Ok(0) => break,
                        Ok(count) => {
                            let encoded =
                                base64::engine::general_purpose::STANDARD.encode(&buffer[..count]);
                            let _ = thread_app.emit(
                                "terminal:data",
                                TerminalOutputEvent {
                                    id: thread_id.clone(),
                                    data: encoded,
                                },
                            );
                        }
                        Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
                        Err(_) => break,
                    }
                }
                if let Some(manager) = thread_app.try_state::<TerminalManager>() {
                    manager.remove_if_token(&thread_id, token);
                }
                let _ = thread_app.emit(
                    "terminal:exit",
                    TerminalExitEvent {
                        id: thread_id.clone(),
                    },
                );
            })
            .map_err(|error| {
                ApiError::new(
                    "terminal.thread_failed",
                    format!("Could not start the terminal reader: {error}"),
                )
            })?;

        Ok(())
    }

    pub fn write(&self, id: &str, data_base64: &str) -> ApiResult<()> {
        if data_base64.len() > MAX_INPUT_CHUNK * 2 {
            return Err(ApiError::new(
                "terminal.input_too_large",
                "Terminal input chunk is too large.",
            ));
        }
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(data_base64)
            .map_err(|_| ApiError::new("terminal.invalid_input", "Invalid terminal input."))?;
        let mut sessions = self
            .sessions
            .lock()
            .map_err(|_| ApiError::new("terminal.lock", "The terminal manager is unavailable."))?;
        let session = sessions.get_mut(id).ok_or_else(|| {
            ApiError::new("terminal.not_found", "This terminal session has ended.")
        })?;
        session.writer.write_all(&bytes).map_err(|error| {
            ApiError::new(
                "terminal.write_failed",
                format!("Could not write to the terminal: {error}"),
            )
        })?;
        session.writer.flush().map_err(|error| {
            ApiError::new(
                "terminal.write_failed",
                format!("Could not flush terminal input: {error}"),
            )
        })?;
        Ok(())
    }

    pub fn resize(&self, id: &str, cols: u16, rows: u16) -> ApiResult<()> {
        let sessions = self
            .sessions
            .lock()
            .map_err(|_| ApiError::new("terminal.lock", "The terminal manager is unavailable."))?;
        let session = sessions.get(id).ok_or_else(|| {
            ApiError::new("terminal.not_found", "This terminal session has ended.")
        })?;
        session
            ._master
            .resize(PtySize {
                rows: rows.clamp(1, 500),
                cols: cols.clamp(2, 600),
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|error| {
                ApiError::new(
                    "terminal.resize_failed",
                    format!("Could not resize the terminal: {error}"),
                )
            })?;
        Ok(())
    }

    pub fn kill(&self, id: &str) -> ApiResult<()> {
        let session = {
            let mut sessions = self
                .sessions
                .lock()
                .map_err(|_| ApiError::new("terminal.lock", "The terminal manager is unavailable."))?;
            sessions.remove(id)
        };
        if let Some(mut session) = session {
            let _ = session.child.kill();
            let _ = session.child.wait();
        }
        Ok(())
    }

    pub fn kill_all(&self) {
        let sessions = match self.sessions.lock() {
            Ok(mut guard) => guard.drain().map(|(_, session)| session).collect::<Vec<_>>(),
            Err(_) => return,
        };
        for mut session in sessions {
            let _ = session.child.kill();
            let _ = session.child.wait();
        }
    }
}

// ---------------------------------------------------------------------------
// Tauri command wrappers
// ---------------------------------------------------------------------------

pub fn command_shells() -> Vec<ShellProfile> {
    available_shells()
}

pub fn command_create(
    app: AppHandle,
    manager: State<'_, TerminalManager>,
    id: String,
    shell: String,
    cwd: Option<String>,
    cols: u16,
    rows: u16,
) -> ApiResult<()> {
    manager.create(app, id, &shell, cwd.as_deref(), cols, rows)
}

pub fn command_write(
    manager: State<'_, TerminalManager>,
    id: String,
    data: String,
) -> ApiResult<()> {
    manager.write(&id, &data)
}

pub fn command_resize(
    manager: State<'_, TerminalManager>,
    id: String,
    cols: u16,
    rows: u16,
) -> ApiResult<()> {
    manager.resize(&id, cols, rows)
}

pub fn command_kill(manager: State<'_, TerminalManager>, id: String) -> ApiResult<()> {
    manager.kill(&id)
}

pub fn command_kill_all(manager: State<'_, TerminalManager>) -> ApiResult<()> {
    manager.kill_all();
    Ok(())
}

/// Kills every live PTY when the application exits. Called from the run loop.
pub fn shutdown(app: &AppHandle) {
    if let Some(manager) = app.try_state::<TerminalManager>() {
        manager.kill_all();
    }
}

#[allow(dead_code)]
fn _assert_path_is_send(_: &Path) {}
