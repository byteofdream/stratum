//! Workspace lifecycle: `.stratum` metadata, recovery of damaged files and
//! project scaffolding. User source files are only created inside a brand-new
//! project folder and are never rewritten by this module.

use crate::error::{ApiError, ApiResult};
use crate::filesystem::{canonical_root, validate_name};
use crate::storage::write_atomic;
use serde::Serialize;
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

const INTERNAL_DIR: &str = ".stratum";

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceData {
    pub root: String,
    pub name: String,
    pub workspace: Value,
    pub settings: Value,
    pub snippets: Value,
    pub warnings: Vec<String>,
}

fn default_workspace() -> Value {
    json!({
        "version": 1,
        "tabs": [],
        "activeTab": null,
        "expandedPaths": [],
        "layout": null
    })
}

fn default_settings() -> Value {
    json!({
        "version": 1,
        "explorer": {
            "showHidden": false,
            "excludes": [
                "node_modules", ".git", "target", "dist", "build", "__pycache__",
                ".stratum", ".DS_Store", "Thumbs.db", ".idea", ".vscode"
            ]
        },
        "search": {
            "include": "",
            "excludes": "node_modules, .git, target, dist, build, __pycache__, .stratum"
        }
    })
}

fn default_snippets() -> Value {
    json!({ "version": 1, "snippets": [] })
}

fn now_ms() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|value| value.as_millis())
        .unwrap_or(0)
}

fn workspace_name(root: &Path) -> String {
    root.file_name()
        .map(|value| value.to_string_lossy().into_owned())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| root.to_string_lossy().into_owned())
}

/// Ensures `.stratum` exists as a real directory inside the workspace and
/// returns its canonical path. A symlinked metadata folder is rejected.
fn ensure_internal_dir(root: &Path) -> ApiResult<PathBuf> {
    let internal = root.join(INTERNAL_DIR);
    match fs::symlink_metadata(&internal) {
        Ok(metadata) => {
            if metadata.file_type().is_symlink() || !metadata.is_dir() {
                return Err(ApiError::new(
                    "workspace.invalid_metadata",
                    ".stratum exists but is not a regular folder. STRATUM will not follow it.",
                ));
            }
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            fs::create_dir(&internal)?;
        }
        Err(error) => return Err(ApiError::from(error)),
    }
    let canonical = dunce::canonicalize(&internal)?;
    if !canonical.starts_with(root) || canonical == root {
        return Err(ApiError::new(
            "path.outside_workspace",
            "The workspace metadata folder points outside of the project.",
        ));
    }
    Ok(canonical)
}

fn read_metadata_file(
    internal: &Path,
    file_name: &str,
    default_value: Value,
    warnings: &mut Vec<String>,
) -> ApiResult<Value> {
    let path = internal.join(file_name);
    if !path.exists() {
        let bytes = serde_json::to_vec_pretty(&default_value)?;
        write_atomic(&path, &bytes)?;
        return Ok(default_value);
    }
    let raw = fs::read_to_string(&path)?;
    match serde_json::from_str::<Value>(&raw) {
        Ok(value) if value.is_object() => Ok(value),
        parsed => {
            let reason = match parsed {
                Ok(_) => "it did not contain a JSON object".to_string(),
                Err(error) => error.to_string(),
            };
            let backup = internal.join(format!(
                "{file_name}.corrupt-{}.bak",
                now_ms()
            ));
            let backup_note = match fs::rename(&path, &backup) {
                Ok(()) => format!(" A backup was saved as {}", backup.to_string_lossy()),
                Err(error) => format!(" The damaged file could not be backed up: {error}"),
            };
            let bytes = serde_json::to_vec_pretty(&default_value)?;
            write_atomic(&path, &bytes)?;
            warnings.push(format!(
                ".stratum/{file_name} was damaged ({reason}) and has been reset to defaults.{backup_note}"
            ));
            Ok(default_value)
        }
    }
}

pub fn init_workspace(root: &str) -> ApiResult<WorkspaceData> {
    let root = canonical_root(root)?;
    let internal = ensure_internal_dir(&root)?;
    let mut warnings = Vec::new();

    let workspace = read_metadata_file(
        &internal,
        "workspace.json",
        default_workspace(),
        &mut warnings,
    )?;
    let settings = read_metadata_file(
        &internal,
        "settings.json",
        default_settings(),
        &mut warnings,
    )?;
    let snippets = read_metadata_file(
        &internal,
        "snippets.json",
        default_snippets(),
        &mut warnings,
    )?;

    Ok(WorkspaceData {
        root: root.to_string_lossy().into_owned(),
        name: workspace_name(&root),
        workspace,
        settings,
        snippets,
        warnings,
    })
}

pub fn save_workspace_file(root: &str, name: &str, value: &Value) -> ApiResult<()> {
    if !value.is_object() {
        return Err(ApiError::new(
            "workspace.invalid_data",
            "Workspace metadata must be a JSON object.",
        ));
    }
    let file_name = match name {
        "workspace" => "workspace.json",
        "settings" => "settings.json",
        "snippets" => "snippets.json",
        _ => {
            return Err(ApiError::new(
                "workspace.invalid_file",
                "Unknown workspace metadata file.",
            ))
        }
    };
    let root = canonical_root(root)?;
    let internal = ensure_internal_dir(&root)?;
    let target = internal.join(file_name);
    if let Ok(metadata) = fs::symlink_metadata(&target) {
        if metadata.file_type().is_symlink() || !metadata.is_file() {
            return Err(ApiError::new(
                "workspace.invalid_metadata",
                "Workspace metadata files must be regular files.",
            ));
        }
    }
    let bytes = serde_json::to_vec_pretty(value)?;
    write_atomic(&target, &bytes)
}

fn cargo_package_name(name: &str) -> String {
    let mut package: String = name
        .chars()
        .map(|character| {
            if character.is_ascii_alphanumeric() || character == '_' || character == '-' {
                character.to_ascii_lowercase()
            } else {
                '-'
            }
        })
        .collect();
    while package.contains("--") {
        package = package.replace("--", "-");
    }
    let package = package.trim_matches('-').to_string();
    if package.is_empty() {
        "stratum-app".into()
    } else if package.as_bytes()[0].is_ascii_digit() {
        format!("app-{package}")
    } else {
        package
    }
}

fn write_template_file(target: &Path, relative: &str, content: &str) -> ApiResult<()> {
    let path = target.join(relative);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    fs::write(path, content)?;
    Ok(())
}

fn scaffold_project(target: &Path, name: &str, template: &str) -> ApiResult<()> {
    match template {
        "empty" => Ok(()),
        "web" => {
            write_template_file(
                target,
                "index.html",
                &format!(
                    "<!doctype html>\n<html lang=\"en\">\n<head>\n  <meta charset=\"utf-8\">\n  <meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n  <title>{name}</title>\n  <link rel=\"stylesheet\" href=\"styles.css\">\n</head>\n<body>\n  <main class=\"card\">\n    <p class=\"eyebrow\">STRATUM PROJECT</p>\n    <h1>{name}</h1>\n    <p>Edit <code>index.html</code>, then use <strong>Preview HTML</strong> to see your changes.</p>\n    <button id=\"counter\">Clicked 0 times</button>\n  </main>\n  <script src=\"script.js\"></script>\n</body>\n</html>\n"
                ),
            )?;
            write_template_file(
                target,
                "styles.css",
                ":root {\n  color-scheme: dark;\n  font-family: system-ui, sans-serif;\n}\n\nbody {\n  min-height: 100vh;\n  margin: 0;\n  display: grid;\n  place-items: center;\n  background: #111318;\n  color: #f0f1f7;\n}\n\n.card {\n  max-width: 34rem;\n  padding: 2.5rem;\n  border: 1px solid #303541;\n  border-radius: 24px;\n  background: #191c23;\n}\n\n.eyebrow {\n  color: #b8c4ff;\n  font-size: 0.75rem;\n  letter-spacing: 0.12em;\n}\n\nbutton {\n  margin-top: 1rem;\n  padding: 0.7rem 1.2rem;\n  border: 0;\n  border-radius: 999px;\n  background: #b8c4ff;\n  color: #151a2e;\n  font: inherit;\n  font-weight: 600;\n  cursor: pointer;\n}\n",
            )?;
            write_template_file(
                target,
                "script.js",
                "const button = document.querySelector('#counter');\nlet clicks = 0;\n\nbutton?.addEventListener('click', () => {\n  clicks += 1;\n  button.textContent = `Clicked ${clicks} time${clicks === 1 ? '' : 's'}`;\n});\n",
            )?;
            Ok(())
        }
        "python" => {
            write_template_file(
                target,
                "main.py",
                &format!(
                    "\"\"\"Entry point for {name}.\"\"\"\n\n\ndef main() -> None:\n    print(\"Hello from {name}\")\n\n\nif __name__ == \"__main__\":\n    main()\n"
                ),
            )?;
            Ok(())
        }
        "rust" => {
            let package = cargo_package_name(name);
            write_template_file(
                target,
                "Cargo.toml",
                &format!(
                    "[package]\nname = \"{package}\"\nversion = \"0.1.0\"\nedition = \"2021\"\n\n[dependencies]\n"
                ),
            )?;
            write_template_file(
                target,
                "src/main.rs",
                &format!("fn main() {{\n    println!(\"Hello from {name}\");\n}}\n"),
            )?;
            write_template_file(target, ".gitignore", "/target\n")?;
            Ok(())
        }
        _ => Err(ApiError::new(
            "project.invalid_template",
            "Unknown project template.",
        )),
    }
}

pub fn create_project(parent_dir: &str, name: &str, template: &str) -> ApiResult<WorkspaceData> {
    validate_name(name)?;
    if !matches!(template, "empty" | "web" | "python" | "rust") {
        return Err(ApiError::new(
            "project.invalid_template",
            "Unknown project template.",
        ));
    }
    let parent = dunce::canonicalize(parent_dir).map_err(|_| {
        ApiError::new(
            "project.invalid_parent",
            "Choose an existing folder as the project location.",
        )
    })?;
    if !parent.is_dir() {
        return Err(ApiError::new(
            "project.invalid_parent",
            "The selected project location is not a folder.",
        ));
    }
    let target = parent.join(name);
    if fs::symlink_metadata(&target).is_ok() {
        return Err(ApiError::new(
            "project.already_exists",
            format!("A file or folder named “{name}” already exists in that location."),
        ));
    }
    fs::create_dir(&target)?;

    let result = (|| -> ApiResult<WorkspaceData> {
        scaffold_project(&target, name, template)?;
        let root = target.to_string_lossy().into_owned();
        init_workspace(&root)
    })();

    if result.is_err() {
        // The folder was created by this invocation moments ago, so rolling
        // back a partial scaffold cannot remove user data.
        let _ = fs::remove_dir_all(&target);
    }
    result
}
