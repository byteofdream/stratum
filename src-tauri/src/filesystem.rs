//! Workspace-confined filesystem operations.
//!
//! Every command resolves paths against a canonical workspace root and refuses
//! to touch anything outside of it. Symlinks are resolved before the check, so
//! a link inside the project cannot be used to read or modify external files.

use crate::error::{ApiError, ApiResult};
use base64::Engine;
use serde::Serialize;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

const MAX_TEXT_FILE: u64 = 8 * 1024 * 1024;
const MAX_WRITE_SIZE: usize = 24 * 1024 * 1024;
const MAX_ASSET_FILE: u64 = 6 * 1024 * 1024;
const INTERNAL_DIR: &str = ".stratum";

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirEntryDto {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub is_symlink: bool,
    pub hidden: bool,
    pub size: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileEntryDto {
    pub name: String,
    pub path: String,
    pub relative: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileContentDto {
    pub path: String,
    pub content: String,
    pub size: u64,
    pub modified_ms: u64,
}

pub fn canonical_root(root: &str) -> ApiResult<PathBuf> {
    let raw = PathBuf::from(root);
    let canonical = dunce::canonicalize(&raw).map_err(|error| {
        ApiError::new(
            "workspace.not_found",
            format!("Workspace folder is not accessible: {error}"),
        )
    })?;
    if !canonical.is_dir() {
        return Err(ApiError::new(
            "workspace.not_a_directory",
            "The workspace path is not a folder.",
        ));
    }
    Ok(canonical)
}

fn absolute(root: &Path, path: &str) -> PathBuf {
    let candidate = PathBuf::from(path);
    if candidate.is_absolute() {
        candidate
    } else {
        root.join(candidate)
    }
}

fn ensure_inside(root: &Path, target: &Path) -> ApiResult<()> {
    if target == root || target.starts_with(root) {
        Ok(())
    } else {
        Err(ApiError::new(
            "path.outside_workspace",
            "The selected path is outside of the current workspace.",
        ))
    }
}

fn resolve_existing(root: &Path, path: &str) -> ApiResult<PathBuf> {
    let candidate = absolute(root, path);
    let canonical = dunce::canonicalize(&candidate).map_err(|error| {
        if error.kind() == std::io::ErrorKind::NotFound {
            ApiError::new("path.not_found", "The file or folder no longer exists.")
        } else {
            ApiError::from(error)
        }
    })?;
    ensure_inside(root, &canonical)?;
    Ok(canonical)
}

fn is_protected(root: &Path, target: &Path) -> bool {
    target == root || target == root.join(INTERNAL_DIR)
}

pub(crate) fn validate_name(name: &str) -> ApiResult<()> {
    if name.is_empty() || name.trim() != name {
        return Err(ApiError::new(
            "path.invalid_name",
            "A name cannot be empty or start / end with spaces.",
        ));
    }
    if name == "." || name == ".." {
        return Err(ApiError::new("path.invalid_name", "This name is reserved."));
    }
    if name.chars().any(|c| c == '/' || c == '\\' || c == '\0') {
        return Err(ApiError::new(
            "path.invalid_name",
            "A name cannot contain path separators.",
        ));
    }
    if name.chars().count() > 255 {
        return Err(ApiError::new(
            "path.invalid_name",
            "A name cannot be longer than 255 characters.",
        ));
    }

    #[cfg(windows)]
    {
        if name
            .chars()
            .any(|c| matches!(c, '<' | '>' | ':' | '"' | '|' | '?' | '*') || (c as u32) < 32)
        {
            return Err(ApiError::new(
                "path.invalid_name",
                "The name contains characters that are not allowed on Windows.",
            ));
        }
        if name.ends_with('.') || name.ends_with(' ') {
            return Err(ApiError::new(
                "path.invalid_name",
                "Windows does not allow names that end with a dot or a space.",
            ));
        }
        let stem = name.split('.').next().unwrap_or(name).to_ascii_uppercase();
        let reserved = matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
            || ((stem.starts_with("COM") || stem.starts_with("LPT"))
                && stem.len() == 4
                && stem.as_bytes()[3].is_ascii_digit());
        if reserved {
            return Err(ApiError::new(
                "path.invalid_name",
                "This name is reserved by Windows.",
            ));
        }
    }

    Ok(())
}

fn resolve_new_child(root: &Path, parent: &str, name: &str) -> ApiResult<PathBuf> {
    validate_name(name)?;
    let parent_path = resolve_existing(root, parent)?;
    if !parent_path.is_dir() {
        return Err(ApiError::new(
            "path.not_a_directory",
            "The destination is not a folder.",
        ));
    }
    let target = parent_path.join(name);
    if fs::symlink_metadata(&target).is_ok() {
        return Err(ApiError::new(
            "path.already_exists",
            format!("“{name}” already exists in this folder."),
        ));
    }
    Ok(target)
}

fn is_hidden(name: &str, path: &Path) -> bool {
    if name.starts_with('.') {
        return true;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if let Ok(metadata) = fs::symlink_metadata(path) {
            // FILE_ATTRIBUTE_HIDDEN
            return metadata.file_attributes() & 0x2 != 0;
        }
    }
    #[cfg(not(windows))]
    let _ = path;
    false
}

fn is_excluded(name: &str, excludes: &[String]) -> bool {
    if name == INTERNAL_DIR {
        return true;
    }
    excludes.iter().any(|pattern| {
        if cfg!(windows) {
            pattern.eq_ignore_ascii_case(name)
        } else {
            pattern == name
        }
    })
}

fn modified_ms(metadata: &fs::Metadata) -> u64 {
    metadata
        .modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}

fn path_string(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

pub fn list_directory(
    root: &str,
    dir: &str,
    show_hidden: bool,
    excludes: &[String],
) -> ApiResult<Vec<DirEntryDto>> {
    let root = canonical_root(root)?;
    let target = resolve_existing(&root, dir)?;
    if !target.is_dir() {
        return Err(ApiError::new(
            "path.not_a_directory",
            "The requested entry is not a folder.",
        ));
    }

    let mut entries = Vec::new();
    for item in fs::read_dir(&target)? {
        let item = match item {
            Ok(value) => value,
            Err(_) => continue,
        };
        let name = item.file_name().to_string_lossy().into_owned();
        if is_excluded(&name, excludes) {
            continue;
        }
        let path = item.path();
        let metadata = match fs::symlink_metadata(&path) {
            Ok(value) => value,
            Err(_) => continue,
        };
        let file_type = metadata.file_type();
        let hidden = is_hidden(&name, &path);
        if hidden && !show_hidden {
            continue;
        }
        entries.push(DirEntryDto {
            name,
            path: path_string(&path),
            is_dir: file_type.is_dir(),
            is_symlink: file_type.is_symlink(),
            hidden,
            size: if file_type.is_file() { metadata.len() } else { 0 },
        });
    }

    entries.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
            .then_with(|| a.name.cmp(&b.name))
    });
    Ok(entries)
}

pub fn list_workspace_files(
    root: &str,
    show_hidden: bool,
    excludes: &[String],
    limit: usize,
) -> ApiResult<Vec<FileEntryDto>> {
    let root = canonical_root(root)?;
    let limit = limit.clamp(1, 20_000);
    let mut files = Vec::new();

    let walker = walkdir::WalkDir::new(&root)
        .follow_links(false)
        .into_iter()
        .filter_entry(|entry| {
            if entry.depth() == 0 {
                return true;
            }
            let name = entry.file_name().to_string_lossy();
            if is_excluded(&name, excludes) {
                return false;
            }
            if is_hidden(&name, entry.path()) && !show_hidden {
                return false;
            }
            true
        });

    for entry in walker.flatten() {
        if files.len() >= limit {
            break;
        }
        if !entry.file_type().is_file() {
            continue;
        }
        let path = entry.path();
        let relative = path
            .strip_prefix(&root)
            .unwrap_or(path)
            .to_string_lossy()
            .replace('\\', "/");
        files.push(FileEntryDto {
            name: entry.file_name().to_string_lossy().into_owned(),
            path: path_string(path),
            relative,
        });
    }

    files.sort_by(|a, b| a.relative.to_lowercase().cmp(&b.relative.to_lowercase()));
    Ok(files)
}

pub fn read_file(root: &str, path: &str) -> ApiResult<FileContentDto> {
    let root = canonical_root(root)?;
    let target = resolve_existing(&root, path)?;
    ensure_readable_document(&root, &target)?;
    let metadata = fs::metadata(&target)?;
    if !metadata.is_file() {
        return Err(ApiError::new(
            "path.not_a_file",
            "The requested entry is not a file.",
        ));
    }
    if metadata.len() > MAX_TEXT_FILE {
        return Err(ApiError::new(
            "file.too_large",
            format!(
                "This file is larger than {} MB and cannot be opened in the text editor.",
                MAX_TEXT_FILE / (1024 * 1024)
            ),
        ));
    }
    let bytes = fs::read(&target)?;
    if bytes.iter().take(8192).any(|byte| *byte == 0) {
        return Err(ApiError::new(
            "file.binary",
            "This looks like a binary file and cannot be opened in the text editor.",
        ));
    }
    let content = String::from_utf8(bytes).map_err(|_| {
        ApiError::new(
            "file.encoding",
            "This file is not valid UTF-8 text. STRATUM currently edits UTF-8 files only.",
        )
    })?;
    Ok(FileContentDto {
        path: path_string(&target),
        content,
        size: metadata.len(),
        modified_ms: modified_ms(&metadata),
    })
}

/// `.stratum` metadata is available through the dedicated workspace commands,
/// but it never becomes a regular editor document.
fn ensure_readable_document(root: &Path, target: &Path) -> ApiResult<()> {
    let internal = root.join(INTERNAL_DIR);
    if target == root || target == internal || target.starts_with(&internal) {
        return Err(ApiError::new(
            "path.protected",
            "Internal workspace metadata cannot be opened as a document.",
        ));
    }
    Ok(())
}

pub fn write_file(root: &str, path: &str, content: &str) -> ApiResult<FileContentDto> {
    if content.len() > MAX_WRITE_SIZE {
        return Err(ApiError::new(
            "file.too_large",
            "The document is too large to save.",
        ));
    }
    let root = canonical_root(root)?;
    let absolute = absolute(&root, path);

    // Existing paths are canonicalized (so symlink escapes are rejected);
    // new paths are validated through their canonical parent directory.
    let target = if fs::symlink_metadata(&absolute).is_ok() {
        let existing = resolve_existing(&root, path)?;
        if is_protected(&root, &existing) {
            return Err(ApiError::new(
                "path.protected",
                "This location is managed by STRATUM and cannot be overwritten.",
            ));
        }
        existing
    } else {
        let parent = absolute.parent().ok_or_else(|| {
            ApiError::new("path.invalid", "The destination path has no parent folder.")
        })?;
        let parent = dunce::canonicalize(parent)?;
        ensure_inside(&root, &parent)?;
        let file_name = absolute
            .file_name()
            .and_then(|value| value.to_str())
            .ok_or_else(|| ApiError::new("path.invalid", "Invalid file name."))?;
        validate_name(file_name)?;
        parent.join(file_name)
    };

    if let Ok(metadata) = fs::metadata(&target) {
        if metadata.is_dir() {
            return Err(ApiError::new(
                "path.is_directory",
                "A folder cannot be overwritten with a file.",
            ));
        }
    }

    write_atomic(&target, content.as_bytes())?;
    let metadata = fs::metadata(&target)?;
    Ok(FileContentDto {
        path: path_string(&target),
        content: content.to_string(),
        size: metadata.len(),
        modified_ms: modified_ms(&metadata),
    })
}

fn write_atomic(target: &Path, bytes: &[u8]) -> ApiResult<()> {
    let parent = target.parent().ok_or_else(|| {
        ApiError::new("path.invalid", "The destination path has no parent folder.")
    })?;
    let file_name = target
        .file_name()
        .map(|value| value.to_string_lossy().into_owned())
        .unwrap_or_else(|| "file".into());
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|value| value.as_nanos())
        .unwrap_or(0);
    let temp = parent.join(format!(
        ".{file_name}.stratum-{}-{stamp}.tmp",
        std::process::id()
    ));

    let write_result = (|| -> std::io::Result<()> {
        let mut file = OpenOptions::new().write(true).create_new(true).open(&temp)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        Ok(())
    })();
    if let Err(error) = write_result {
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

pub fn create_file(root: &str, parent: &str, name: &str) -> ApiResult<DirEntryDto> {
    let root = canonical_root(root)?;
    let target = resolve_new_child(&root, parent, name)?;
    let file = OpenOptions::new().write(true).create_new(true).open(&target)?;
    let size = file.metadata().map(|meta| meta.len()).unwrap_or(0);
    Ok(DirEntryDto {
        name: name.to_string(),
        path: path_string(&target),
        is_dir: false,
        is_symlink: false,
        hidden: name.starts_with('.'),
        size,
    })
}

pub fn create_dir(root: &str, parent: &str, name: &str) -> ApiResult<DirEntryDto> {
    let root = canonical_root(root)?;
    let target = resolve_new_child(&root, parent, name)?;
    fs::create_dir(&target)?;
    Ok(DirEntryDto {
        name: name.to_string(),
        path: path_string(&target),
        is_dir: true,
        is_symlink: false,
        hidden: name.starts_with('.'),
        size: 0,
    })
}

pub fn rename_path(root: &str, path: &str, new_name: &str) -> ApiResult<String> {
    validate_name(new_name)?;
    let root = canonical_root(root)?;
    let source = resolve_existing(&root, path)?;
    if is_protected(&root, &source) {
        return Err(ApiError::new(
            "path.protected",
            "This folder is managed by STRATUM and cannot be renamed.",
        ));
    }
    let parent = source.parent().ok_or_else(|| {
        ApiError::new("path.invalid", "The workspace root cannot be renamed here.")
    })?;
    let target = parent.join(new_name);

    if let Ok(existing) = fs::symlink_metadata(&target) {
        let same_ignore_case = source
            .file_name()
            .and_then(|value| value.to_str())
            .zip(target.file_name().and_then(|value| value.to_str()))
            .map(|(a, b)| a.eq_ignore_ascii_case(b))
            .unwrap_or(false);
        // A case-only rename on Windows sees its own source as an existing
        // destination; any other collision is an error.
        if existing.file_type().is_dir() != source.is_dir() || !same_ignore_case {
            return Err(ApiError::new(
                "path.already_exists",
                format!("“{new_name}” already exists in this folder."),
            ));
        }
        if !cfg!(windows) {
            return Err(ApiError::new(
                "path.already_exists",
                format!("“{new_name}” already exists in this folder."),
            ));
        }
    }

    fs::rename(&source, &target)?;
    let canonical = dunce::canonicalize(&target).unwrap_or(target);
    Ok(path_string(&canonical))
}

pub fn delete_path(root: &str, path: &str) -> ApiResult<()> {
    let root = canonical_root(root)?;
    let target = resolve_existing(&root, path)?;
    if is_protected(&root, &target) {
        return Err(ApiError::new(
            "path.protected",
            "The workspace root and its .stratum folder are protected.",
        ));
    }
    trash::delete(&target).map_err(|error| {
        ApiError::new(
            "fs.trash_failed",
            format!("Could not move the item to the system trash: {error}"),
        )
    })?;
    Ok(())
}

fn unique_destination(dest_dir: &Path, name: &str, is_dir: bool) -> PathBuf {
    let first = dest_dir.join(name);
    if fs::symlink_metadata(&first).is_err() {
        return first;
    }
    let (stem, extension) = if is_dir {
        (name.to_string(), String::new())
    } else {
        match name.rfind('.') {
            Some(index) if index > 0 => (name[..index].to_string(), name[index..].to_string()),
            _ => (name.to_string(), String::new()),
        }
    };
    for index in 1..10_000 {
        let suffix = if index == 1 {
            " copy".to_string()
        } else {
            format!(" copy {index}")
        };
        let candidate = dest_dir.join(format!("{stem}{suffix}{extension}"));
        if fs::symlink_metadata(&candidate).is_err() {
            return candidate;
        }
    }
    dest_dir.join(format!("{name}-copy"))
}

fn copy_recursive(source: &Path, destination: &Path) -> ApiResult<()> {
    let metadata = fs::symlink_metadata(source)?;
    let file_type = metadata.file_type();
    if file_type.is_symlink() {
        return Err(ApiError::new(
            "fs.symlink_unsupported",
            "Copying symbolic links is not supported for safety reasons.",
        ));
    }
    if file_type.is_dir() {
        fs::create_dir(destination)?;
        for entry in fs::read_dir(source)? {
            let entry = entry?;
            let child_source = entry.path();
            let child_destination = destination.join(entry.file_name());
            if let Err(error) = copy_recursive(&child_source, &child_destination) {
                let _ = fs::remove_dir_all(destination);
                return Err(error);
            }
        }
    } else if file_type.is_file() {
        fs::copy(source, destination)?;
    }
    Ok(())
}

fn resolve_destination_dir(root: &Path, dest_dir: &str) -> ApiResult<PathBuf> {
    let destination = resolve_existing(root, dest_dir)?;
    if !destination.is_dir() {
        return Err(ApiError::new(
            "path.not_a_directory",
            "Files can only be pasted into a folder.",
        ));
    }
    Ok(destination)
}

pub fn copy_path(root: &str, source: &str, dest_dir: &str) -> ApiResult<String> {
    let root = canonical_root(root)?;
    let source = resolve_existing(&root, source)?;
    if is_protected(&root, &source) {
        return Err(ApiError::new(
            "path.protected",
            "Workspace metadata cannot be copied as a project item.",
        ));
    }
    let dest_dir = resolve_destination_dir(&root, dest_dir)?;
    if source.is_dir() && dest_dir.starts_with(&source) {
        return Err(ApiError::new(
            "fs.invalid_destination",
            "A folder cannot be copied into itself.",
        ));
    }
    let name = source
        .file_name()
        .map(|value| value.to_string_lossy().into_owned())
        .unwrap_or_else(|| "item".into());
    let target = unique_destination(&dest_dir, &name, source.is_dir());
    copy_recursive(&source, &target)?;
    Ok(path_string(&target))
}

pub fn move_path(root: &str, source: &str, dest_dir: &str) -> ApiResult<String> {
    let root = canonical_root(root)?;
    let source = resolve_existing(&root, source)?;
    if is_protected(&root, &source) {
        return Err(ApiError::new(
            "path.protected",
            "Workspace metadata cannot be moved.",
        ));
    }
    let dest_dir = resolve_destination_dir(&root, dest_dir)?;
    if source.is_dir() && dest_dir.starts_with(&source) {
        return Err(ApiError::new(
            "fs.invalid_destination",
            "A folder cannot be moved into itself.",
        ));
    }
    let name = source
        .file_name()
        .map(|value| value.to_string_lossy().into_owned())
        .unwrap_or_default();
    let target = dest_dir.join(&name);
    if source == target || source.parent() == Some(dest_dir.as_path()) {
        return Ok(path_string(&source));
    }
    if fs::symlink_metadata(&target).is_ok() {
        return Err(ApiError::new(
            "path.already_exists",
            format!("“{name}” already exists in the destination folder."),
        ));
    }

    match fs::rename(&source, &target) {
        Ok(()) => Ok(path_string(&target)),
        Err(error) if error.raw_os_error() == Some(17) || error.raw_os_error() == Some(18) => {
            // EXDEV (Unix) / ERROR_NOT_SAME_DEVICE (Windows): fall back to a
            // copy followed by removal so moving across drives still works.
            copy_recursive(&source, &target)?;
            if source.is_dir() {
                fs::remove_dir_all(&source)?;
            } else {
                fs::remove_file(&source)?;
            }
            Ok(path_string(&target))
        }
        Err(error) => Err(ApiError::from(error)),
    }
}

pub fn read_file_base64(root: &str, path: &str) -> ApiResult<String> {
    let root = canonical_root(root)?;
    let target = resolve_existing(&root, path)?;
    let metadata = fs::metadata(&target)?;
    if !metadata.is_file() {
        return Err(ApiError::new(
            "path.not_a_file",
            "The requested asset is not a file.",
        ));
    }
    if metadata.len() > MAX_ASSET_FILE {
        return Err(ApiError::new(
            "file.too_large",
            "The asset is too large to inline in the preview.",
        ));
    }
    let extension = target
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let mime = match extension.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        "ico" => "image/x-icon",
        "bmp" => "image/bmp",
        "avif" => "image/avif",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "ttf" => "font/ttf",
        "otf" => "font/otf",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "ogg" => "audio/ogg",
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        _ => {
            return Err(ApiError::new(
                "file.unsupported_asset",
                "This file type cannot be embedded in the preview.",
            ))
        }
    };
    let bytes = fs::read(&target)?;
    let encoded = base64::engine::general_purpose::STANDARD.encode(bytes);
    Ok(format!("data:{mime};base64,{encoded}"))
}
