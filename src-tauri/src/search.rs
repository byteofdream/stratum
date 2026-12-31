//! Project-wide text search and replace.
//!
//! Scanning happens in Rust so the webview stays responsive. Files larger than
//! 2 MB, binary files, symlinks and excluded directories are skipped. Results
//! carry character-based offsets so they can be highlighted safely in UTF-8.

use crate::error::{ApiError, ApiResult};
use crate::filesystem::canonical_root;
use crate::storage::write_atomic;
use globset::{Glob, GlobSet, GlobSetBuilder};
use regex::{Regex, RegexBuilder};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Instant;
use walkdir::WalkDir;

const MAX_SEARCH_FILE: u64 = 2 * 1024 * 1024;
const MAX_RESULTS_DEFAULT: usize = 500;
const MAX_RESULTS_CAP: usize = 5_000;
const PREVIEW_CHARS: usize = 240;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SearchOptions {
    pub regex: bool,
    pub case_sensitive: bool,
    pub whole_word: bool,
    pub include: String,
    pub excludes: String,
    pub max_results: Option<usize>,
}

impl Default for SearchOptions {
    fn default() -> Self {
        Self {
            regex: false,
            case_sensitive: false,
            whole_word: false,
            include: String::new(),
            excludes: String::new(),
            max_results: None,
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchMatch {
    pub path: String,
    pub relative: String,
    pub line: u32,
    pub column: u32,
    pub line_text: String,
    pub match_start: u32,
    pub match_len: u32,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchResponse {
    pub matches: Vec<SearchMatch>,
    pub files_scanned: usize,
    pub truncated: bool,
    pub elapsed_ms: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReplaceResponse {
    pub files_changed: usize,
    pub replacements: usize,
}

struct Filters {
    include: Option<GlobSet>,
    exclude_globs: GlobSet,
    exclude_names: Vec<String>,
}

fn split_patterns(raw: &str) -> Vec<String> {
    raw.split(|character| character == ',' || character == ';' || character == '\n')
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
        .collect()
}

fn has_glob_characters(pattern: &str) -> bool {
    pattern
        .chars()
        .any(|character| matches!(character, '*' | '?' | '[' | ']' | '{' | '}'))
}

fn build_globset(patterns: &[String]) -> ApiResult<Option<GlobSet>> {
    if patterns.is_empty() {
        return Ok(None);
    }
    let mut builder = GlobSetBuilder::new();
    for pattern in patterns {
        let glob = Glob::new(pattern).map_err(|error| {
            ApiError::new(
                "search.invalid_pattern",
                format!("Invalid file pattern “{pattern}”: {error}"),
            )
        })?;
        builder.add(glob);
    }
    let set = builder.build().map_err(|error| {
        ApiError::new(
            "search.invalid_pattern",
            format!("Invalid file pattern: {error}"),
        )
    })?;
    Ok(Some(set))
}

fn build_filters(options: &SearchOptions) -> ApiResult<Filters> {
    let include_patterns = split_patterns(&options.include);
    let include = build_globset(&include_patterns)?;

    let exclude_patterns = split_patterns(&options.excludes);
    let mut glob_patterns = Vec::new();
    let mut exclude_names = Vec::new();
    for pattern in exclude_patterns {
        if has_glob_characters(&pattern) {
            glob_patterns.push(pattern);
        } else {
            glob_patterns.push(pattern.clone());
            exclude_names.push(pattern.to_lowercase());
        }
    }
    let exclude_globs = build_globset(&glob_patterns)?.unwrap_or_else(|| GlobSetBuilder::new().build().unwrap());

    Ok(Filters {
        include,
        exclude_globs,
        exclude_names,
    })
}

fn build_regex(query: &str, options: &SearchOptions) -> ApiResult<Regex> {
    let mut pattern = if options.regex {
        query.to_string()
    } else {
        regex::escape(query)
    };
    if options.whole_word {
        pattern = format!(r"\b(?:{pattern})\b");
    }
    let regex = RegexBuilder::new(&pattern)
        .case_insensitive(!options.case_sensitive)
        .size_limit(8 * 1024 * 1024)
        .build()
        .map_err(|error| {
            ApiError::new(
                "search.invalid_regex",
                format!("Invalid regular expression: {error}"),
            )
        })?;
    if regex.is_match("") {
        return Err(ApiError::new(
            "search.empty_match",
            "The expression matches empty text. Make the pattern more specific.",
        ));
    }
    Ok(regex)
}

fn normalize_relative(root: &Path, path: &Path) -> String {
    path.strip_prefix(root)
        .unwrap_or(path)
        .to_string_lossy()
        .replace('\\', "/")
}

fn collect_candidates(root: &Path, filters: &Filters) -> Vec<(PathBuf, String)> {
    let mut files = Vec::new();
    let walker = WalkDir::new(root)
        .follow_links(false)
        .into_iter()
        .filter_entry(|entry| {
            if entry.depth() == 0 {
                return true;
            }
            let name_lower = entry.file_name().to_string_lossy().to_lowercase();
            if name_lower == ".git" || name_lower == ".stratum" {
                return false;
            }
            if entry.file_type().is_symlink() {
                return false;
            }
            let relative = normalize_relative(root, entry.path());
            if filters.exclude_names.iter().any(|name| name == &name_lower) {
                return false;
            }
            if filters.exclude_globs.is_match(&relative)
                || filters
                    .exclude_globs
                    .is_match(entry.file_name().to_string_lossy().as_ref())
            {
                return false;
            }
            true
        });

    for entry in walker.flatten() {
        if !entry.file_type().is_file() {
            continue;
        }
        let relative = normalize_relative(root, entry.path());
        let file_name = entry.file_name().to_string_lossy();
        if let Some(include) = &filters.include {
            if !include.is_match(&relative) && !include.is_match(file_name.as_ref()) {
                continue;
            }
        }
        let metadata = match entry.metadata() {
            Ok(value) => value,
            Err(_) => continue,
        };
        if metadata.len() > MAX_SEARCH_FILE {
            continue;
        }
        files.push((entry.path().to_path_buf(), relative));
    }
    files
}

fn read_text_candidate(path: &Path) -> Option<String> {
    let bytes = fs::read(path).ok()?;
    if bytes.len() as u64 > MAX_SEARCH_FILE {
        return None;
    }
    if bytes.iter().take(8192).any(|byte| *byte == 0) {
        return None;
    }
    String::from_utf8(bytes).ok()
}

fn make_preview(line: &str, start_byte: usize, end_byte: usize) -> (String, u32, u32) {
    let chars: Vec<char> = line.chars().collect();
    let start_char = line[..start_byte].chars().count();
    let end_char = line[..end_byte].chars().count();
    let total = chars.len();
    let mut window_start = start_char.saturating_sub(60);
    let mut window_end = (window_start + PREVIEW_CHARS).min(total);
    if window_end == total {
        window_start = total.saturating_sub(PREVIEW_CHARS);
        window_end = total;
    }
    if window_start > total {
        window_start = total;
    }
    let preview: String = chars[window_start..window_end].iter().collect();
    (
        preview,
        (start_char - window_start) as u32,
        (end_char - start_char) as u32,
    )
}

pub fn search_project(root: &str, query: &str, options: &SearchOptions) -> ApiResult<SearchResponse> {
    let started = Instant::now();
    if query.is_empty() {
        return Ok(SearchResponse {
            matches: Vec::new(),
            files_scanned: 0,
            truncated: false,
            elapsed_ms: 0,
        });
    }
    let root = canonical_root(root)?;
    let regex = build_regex(query, options)?;
    let filters = build_filters(options)?;
    let limit = options
        .max_results
        .unwrap_or(MAX_RESULTS_DEFAULT)
        .clamp(1, MAX_RESULTS_CAP);

    let candidates = collect_candidates(&root, &filters);
    let mut matches = Vec::new();
    let mut files_scanned = 0usize;
    let mut truncated = false;

    'files: for (path, relative) in candidates {
        let Some(content) = read_text_candidate(&path) else {
            continue;
        };
        files_scanned += 1;
        for (index, line) in content.lines().enumerate() {
            for found in regex.find_iter(line) {
                if found.start() == found.end() {
                    continue;
                }
                let (line_text, match_start, match_len) =
                    make_preview(line, found.start(), found.end());
                let column = line[..found.start()].chars().count() as u32 + 1;
                matches.push(SearchMatch {
                    path: path.to_string_lossy().into_owned(),
                    relative: relative.clone(),
                    line: index as u32 + 1,
                    column,
                    line_text,
                    match_start,
                    match_len,
                });
                if matches.len() >= limit {
                    truncated = true;
                    break 'files;
                }
            }
        }
    }

    Ok(SearchResponse {
        matches,
        files_scanned,
        truncated,
        elapsed_ms: started.elapsed().as_millis() as u64,
    })
}

pub fn replace_in_files(
    root: &str,
    query: &str,
    replacement: &str,
    options: &SearchOptions,
) -> ApiResult<ReplaceResponse> {
    if query.is_empty() {
        return Err(ApiError::new(
            "search.empty_query",
            "Enter the text to replace first.",
        ));
    }
    if replacement.len() > 1024 * 1024 {
        return Err(ApiError::new(
            "search.replacement_too_large",
            "The replacement text is too large.",
        ));
    }
    let root = canonical_root(root)?;
    let regex = build_regex(query, options)?;
    let filters = build_filters(options)?;
    let candidates = collect_candidates(&root, &filters);

    let mut files_changed = 0usize;
    let mut replacements = 0usize;

    for (path, _relative) in candidates {
        let Some(content) = read_text_candidate(&path) else {
            continue;
        };
        if !regex.is_match(&content) {
            continue;
        }
        let count = regex.find_iter(&content).count();
        let updated = regex.replace_all(&content, replacement).into_owned();
        if updated != content {
            if updated.len() > 24 * 1024 * 1024 {
                return Err(ApiError::new(
                    "search.result_too_large",
                    format!(
                        "Replacing in {} would make the file too large.",
                        path.to_string_lossy()
                    ),
                ));
            }
            write_atomic(&path, updated.as_bytes())?;
            files_changed += 1;
            replacements += count;
        }
    }

    Ok(ReplaceResponse {
        files_changed,
        replacements,
    })
}
