/**
 * Persistence bridge: JSON config, SQLite recents and window state live in
 * Rust. This module is the only place the frontend talks to those commands.
 */
import { invoke } from './tauri.js';

export async function loadAppConfig() {
  return invoke('load_app_config');
}

export async function saveAppConfig(config) {
  return invoke('save_app_config', { config });
}

export async function listRecentProjects() {
  return invoke('recent_projects_list');
}

export async function touchRecentProject(path, name) {
  return invoke('recent_projects_touch', { path, name });
}

export async function removeRecentProject(path) {
  return invoke('recent_projects_remove', { path });
}

export async function pinRecentProject(path, pinned) {
  return invoke('recent_projects_pin', { path, pinned });
}

export async function addRecentFile(projectPath, filePath) {
  return invoke('recent_files_add', { projectPath, filePath });
}

export async function listRecentFiles(projectPath) {
  return invoke('recent_files_list', { projectPath });
}

export async function saveWindowState(state) {
  return invoke('save_window_state', { state });
}

export async function loadAppInfo() {
  return invoke('app_info');
}
