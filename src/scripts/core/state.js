/**
 * Central UI state. State is a plain object with shallow watchers per top-level
 * key. Collections inside a key (tabs, problems, tree) are mutated by their
 * owning module and announced with notify(key).
 */
import { bus } from './events.js';

export const state = {
  /** Persisted global configuration (workspace/settings.js). */
  config: null,
  appInfo: null,
  configWarning: null,

  /** Active workspace descriptor from Rust, or null. */
  workspace: null,
  /** Latest recent-project rows from SQLite. */
  recentProjects: [],
  /** Flat list of workspace files for Quick Open. */
  fileIndex: [],

  /** Editor tabs (owned by editor/tabs.js). */
  tabs: [],
  activeTabId: null,
  closedTabs: [],
  activeEditorKind: 'welcome', // welcome | empty | editor | preview
  cursor: { line: 1, column: 1, selection: 0 },

  /** Explorer runtime state (owned by explorer modules). */
  tree: {
    expanded: new Set(),
    selectedPath: null,
    clipboard: null, // { mode: 'copy' | 'cut', path, name, isDir }
  },

  /** Panel layout (persisted per workspace when one is open). */
  layout: {
    sidebarVisible: true,
    sidebarWidth: 292,
    bottomVisible: false,
    bottomHeight: 268,
    bottomMaximized: false,
    bottomTab: 'terminal', // problems | output | terminal
    activeActivity: 'explorer', // explorer | search | git | extensions
  },

  /** Diagnostics reported by Monaco marker owners. */
  problems: {
    items: [],
    errors: 0,
    warnings: 0,
  },

  /** Latest git status result. */
  git: null,
};

const watchers = new Map();

export function getState() {
  return state;
}

/** Replaces one or more top-level keys and notifies watchers. */
export function setState(patch) {
  for (const [key, value] of Object.entries(patch)) {
    if (state[key] === value) continue;
    state[key] = value;
    notify(key);
  }
}

/** Announces that a mutable collection in `key` has changed. */
export function notify(key) {
  const callbacks = watchers.get(key);
  if (callbacks) {
    for (const callback of [...callbacks]) {
      try {
        callback(state[key]);
      } catch (error) {
        console.error(`[state] watcher for "${key}" failed`, error);
      }
    }
  }
  bus.emit(`state:${key}`, state[key]);
}

/** Watches a top-level state key. Returns an unsubscribe function. */
export function watch(key, callback, { immediate = false } = {}) {
  if (!watchers.has(key)) watchers.set(key, new Set());
  watchers.get(key).add(callback);
  if (immediate) callback(state[key]);
  return () => watchers.get(key)?.delete(callback);
}

/** Resets everything that belongs to the currently open workspace. */
export function resetWorkspaceState() {
  state.workspace = null;
  state.tabs = [];
  state.activeTabId = null;
  state.closedTabs = [];
  state.fileIndex = [];
  state.tree = {
    expanded: new Set(),
    selectedPath: null,
    clipboard: null,
  };
  state.problems = { items: [], errors: 0, warnings: 0 };
  state.git = null;
  state.activeEditorKind = 'welcome';
  state.cursor = { line: 1, column: 1, selection: 0 };
  for (const key of [
    'workspace',
    'tabs',
    'activeTabId',
    'closedTabs',
    'fileIndex',
    'tree',
    'problems',
    'git',
    'activeEditorKind',
    'cursor',
  ]) {
    notify(key);
  }
}
