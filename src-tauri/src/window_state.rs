//! Persists the main window's normal bounds and maximized state.
//!
//! The frontend tracks the last non-maximized bounds (so un-maximizing after a
//! restart restores the right size) and sends them here on close and on a
//! debounced resize/move. On startup the saved bounds are validated against
//! the monitors that currently exist before being applied.

use crate::error::ApiResult;
use crate::storage::write_atomic;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::Path;
use tauri::{PhysicalPosition, PhysicalSize, WebviewWindow};

const MIN_WIDTH: u32 = 980;
const MIN_HEIGHT: u32 = 640;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct WindowState {
    pub x: Option<i32>,
    pub y: Option<i32>,
    pub width: u32,
    pub height: u32,
    pub maximized: bool,
}

impl Default for WindowState {
    fn default() -> Self {
        Self {
            x: None,
            y: None,
            width: 1440,
            height: 900,
            maximized: false,
        }
    }
}

fn state_path(config_dir: &Path) -> std::path::PathBuf {
    config_dir.join("window-state.json")
}

fn load(config_dir: &Path) -> WindowState {
    let path = state_path(config_dir);
    let Ok(raw) = fs::read_to_string(path) else {
        return WindowState::default();
    };
    serde_json::from_str::<WindowState>(&raw).unwrap_or_default()
}

pub fn save(config_dir: &Path, state: &WindowState) -> ApiResult<()> {
    let sanitized = WindowState {
        width: state.width.clamp(MIN_WIDTH, 16_384),
        height: state.height.clamp(MIN_HEIGHT, 16_384),
        x: state.x,
        y: state.y,
        maximized: state.maximized,
    };
    let bytes = serde_json::to_vec_pretty(&sanitized)?;
    write_atomic(&state_path(config_dir), &bytes)
}

fn position_is_visible(window: &WebviewWindow, x: i32, y: i32, width: u32, height: u32) -> bool {
    let Ok(monitors) = window.available_monitors() else {
        return true;
    };
    if monitors.is_empty() {
        return true;
    }
    let visible_width = width.min(240) as i32;
    let visible_height = height.min(120) as i32;
    monitors.iter().any(|monitor| {
        let position = monitor.position();
        let size = monitor.size();
        let left = position.x;
        let top = position.y;
        let right = left + size.width as i32;
        let bottom = top + size.height as i32;
        x + visible_width > left && x < right && y + visible_height > top && y < bottom
    })
}

/// Applies the saved state to the (still hidden) main window and shows it.
pub fn restore_and_show(window: &WebviewWindow, config_dir: &Path) {
    let state = load(config_dir);

    let _ = window.set_size(PhysicalSize::new(
        state.width.clamp(MIN_WIDTH, 16_384),
        state.height.clamp(MIN_HEIGHT, 16_384),
    ));

    if let (Some(x), Some(y)) = (state.x, state.y) {
        if position_is_visible(window, x, y, state.width, state.height) {
            let _ = window.set_position(PhysicalPosition::new(x, y));
        } else {
            let _ = window.center();
        }
    } else {
        let _ = window.center();
    }

    if state.maximized {
        let _ = window.maximize();
    }
    let _ = window.show();
}
