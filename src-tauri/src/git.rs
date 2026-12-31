//! Read-only Git status integration.
//!
//! STRATUM 0.4 deliberately ships a small, real status reader instead of a
//! half-working Git GUI. Stage/commit/diff/branch operations are planned for
//! v0.5 and will be built on top of this module.

use crate::error::ApiResult;
use crate::filesystem::canonical_root;
use serde::Serialize;
use std::process::Command;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitChange {
    pub path: String,
    pub relative: String,
    /// Two-character porcelain code, e.g. ` M`, `M `, `??`.
    pub status: String,
    pub staged: bool,
    pub unstaged: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitStatus {
    pub available: bool,
    pub is_repo: bool,
    pub branch: Option<String>,
    pub upstream: Option<String>,
    pub ahead: u32,
    pub behind: u32,
    pub changes: Vec<GitChange>,
    pub message: Option<String>,
}

fn git_command(root: &str) -> Command {
    let mut command = Command::new("git");
    command.arg("-C").arg(root);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // CREATE_NO_WINDOW: never flash a console window from git status.
        command.creation_flags(0x0800_0000);
    }
    command
}

fn empty_status(available: bool, is_repo: bool, message: Option<&str>) -> GitStatus {
    GitStatus {
        available,
        is_repo,
        branch: None,
        upstream: None,
        ahead: 0,
        behind: 0,
        changes: Vec::new(),
        message: message.map(str::to_string),
    }
}

fn parse_ahead_behind(text: &str) -> (u32, u32) {
    let mut ahead = 0;
    let mut behind = 0;
    for part in text.split(',') {
        let part = part.trim();
        if let Some(value) = part.strip_prefix("ahead ") {
            ahead = value.trim().parse().unwrap_or(0);
        } else if let Some(value) = part.strip_prefix("behind ") {
            behind = value.trim().parse().unwrap_or(0);
        }
    }
    (ahead, behind)
}

pub fn status(root: &str) -> ApiResult<GitStatus> {
    let root = canonical_root(root)?;
    let root_string = root.to_string_lossy().into_owned();
    let output = match git_command(&root_string)
        .args(["status", "--porcelain=v1", "-b", "--untracked-files=all"])
        .output()
    {
        Ok(value) => value,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Ok(empty_status(
                false,
                false,
                Some("Git is not installed or is not available on PATH."),
            ));
        }
        Err(error) => {
            return Ok(empty_status(
                false,
                false,
                Some(&format!("Could not run git: {error}")),
            ));
        }
    };

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let lower = stderr.to_lowercase();
        let message = if lower.contains("not a git repository") {
            "This folder is not a Git repository.".to_string()
        } else if stderr.trim().is_empty() {
            "git status failed.".to_string()
        } else {
            stderr.trim().to_string()
        };
        return Ok(empty_status(true, false, Some(&message)));
    }

    let stdout = String::from_utf8_lossy(&output.stdout);
    let mut result = empty_status(true, true, None);

    for line in stdout.lines() {
        if let Some(header) = line.strip_prefix("## ") {
            let mut branch_part = header;
            if let Some(open) = header.find('[') {
                branch_part = header[..open].trim();
                if let Some(close) = header[open..].find(']') {
                    let inside = &header[open + 1..open + close];
                    let (ahead, behind) = parse_ahead_behind(inside);
                    result.ahead = ahead;
                    result.behind = behind;
                }
            }
            if let Some((local, upstream)) = branch_part.split_once("...") {
                result.branch = Some(local.trim().to_string());
                result.upstream = Some(upstream.trim().to_string());
            } else if let Some(local) = branch_part.strip_prefix("No commits yet on ") {
                result.branch = Some(local.trim().to_string());
            } else if branch_part.starts_with("HEAD (no branch)") {
                result.branch = Some("detached HEAD".to_string());
            } else {
                result.branch = Some(branch_part.trim().to_string());
            }
            continue;
        }

        if line.len() < 4 {
            continue;
        }
        let code = &line[..2];
        let mut relative = line[3..].to_string();
        if let Some((_, new_path)) = relative.rsplit_once(" -> ") {
            relative = new_path.to_string();
        }
        let bytes = code.as_bytes();
        let x = bytes.first().copied().unwrap_or(b' ') as char;
        let y = bytes.get(1).copied().unwrap_or(b' ') as char;
        let untracked = code == "??";
        result.changes.push(GitChange {
            path: root.join(&relative).to_string_lossy().into_owned(),
            relative: relative.replace('\\', "/"),
            status: code.to_string(),
            staged: !untracked && x != ' ' && x != '?',
            unstaged: untracked || (y != ' ' && y != '?') || x == '?',
        });
    }

    Ok(result)
}
