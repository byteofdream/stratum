/**
 * Editor tabs: opening, preview/pinned semantics, dirty tracking, saving,
 * closing, drag reordering, context menus, breadcrumbs and the active editor
 * stage (Monaco host vs. HTML preview host vs. empty states).
 */
import { state, setState, notify } from '../core/state.js';
import { bus } from '../core/events.js';
import { logger } from '../core/logger.js';
import { invoke, pickFile, pickSaveFile } from '../core/tauri.js';
import { addRecentFile } from '../core/storage.js';
import { basename, dirname, samePath, relativeTo, isPathInside, isWindows } from '../core/paths.js';
import { el, icon, iconButton, replace, emptyState } from '../ui/dom.js';
import { showContextMenu } from '../ui/context-menu.js';
import { openDialog, confirmDialog } from '../ui/dialogs.js';
import { notify as toast } from '../ui/notifications.js';
import { errorMessage } from '../ui/format.js';
import { fileIcon } from '../ui/file-icons.js';
import {
  createRecord, getRecord, disposeRecord, rebaseRecord, languageForPath, languageLabel,
} from './models.js';
import {
  ensureMonaco, attachModel, detachModel, revealPosition, focusEditor,
  layoutEditor, applyModelOptions, getEditor, resolveMarkerOwner,
} from './editor.js';

let counter = 0;
let untitledCounter = 0;
let initialized = false;
let restoring = false;
const suspendedDirty = new Set();

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

export function getTab(tabId) {
  return state.tabs.find((tab) => tab.id === tabId) ?? null;
}

export function getActiveTab() {
  return state.activeTabId ? getTab(state.activeTabId) : null;
}

export function findTabByPath(path) {
  return state.tabs.find((tab) => tab.path && (tab.kind === 'file' || tab.kind === 'untitled') && samePath(tab.path, path)) ?? null;
}

function emitTabsChanged(reason = 'tabs') {
  notify('tabs');
  bus.emit('tabs:changed', { reason });
}

function logOutput(level, message) {
  bus.emit('output:log', { level, message, source: 'Editor' });
}

function relativeFor(path) {
  return state.workspace ? relativeTo(state.workspace.root, path) : basename(path);
}

function updateStage() {
  const hasWorkspace = Boolean(state.workspace);
  const active = getActiveTab();
  const welcome = document.getElementById('welcome-screen');
  const empty = document.getElementById('editor-empty');
  const monacoHost = document.getElementById('monaco-host');
  const previewHost = document.getElementById('preview-host');
  const contextbar = document.getElementById('editor-contextbar');

  if (welcome) welcome.hidden = hasWorkspace;
  if (empty) empty.hidden = !hasWorkspace || Boolean(active);
  if (monacoHost) monacoHost.hidden = !active || active.kind === 'preview';
  if (previewHost) previewHost.hidden = !active || active.kind !== 'preview';
  if (contextbar) contextbar.hidden = !active;

  const kind = !hasWorkspace ? 'welcome' : !active ? 'empty' : active.kind === 'preview' ? 'preview' : 'editor';
  if (state.activeEditorKind !== kind) setState({ activeEditorKind: kind });
}

export function updateWindowTitle() {
  bus.emit('titlebar:update');
}

// ---------------------------------------------------------------------------
// Tab creation + model listeners
// ---------------------------------------------------------------------------

function bindModel(tab, record) {
  const disposable = record.model.onDidChangeContent(() => handleModelChange(tab.id));
  record.disposables.push(disposable);
}

function createTabObject({ kind, path = null, name, preview = false, language }) {
  return {
    id: `tab-${++counter}`,
    kind, // 'file' | 'untitled' | 'preview'
    path,
    name,
    relative: path ? relativeFor(path) : name,
    language: language ?? languageForPath(path ?? name),
    preview: Boolean(preview),
    dirty: false,
    savedVersionId: null,
  };
}

function removeTabRecord(tabId) {
  const index = state.tabs.findIndex((tab) => tab.id === tabId);
  if (index >= 0) state.tabs.splice(index, 1);
  disposeRecord(tabId);
}

function handleModelChange(tabId) {
  if (suspendedDirty.has(tabId)) return;
  const tab = getTab(tabId);
  const record = getRecord(tabId);
  if (!tab || !record) return;
  const dirty = record.model.getAlternativeVersionId() !== tab.savedVersionId;
  let changed = false;
  if (dirty !== tab.dirty) {
    tab.dirty = dirty;
    changed = true;
  }
  if (dirty && tab.preview) {
    tab.preview = false;
    changed = true;
  }
  if (changed) {
    emitTabsChanged('dirty');
    renderTabs();
    renderContextbar();
    updateWindowTitle();
  }
}

// ---------------------------------------------------------------------------
// Opening files
// ---------------------------------------------------------------------------

/**
 * Opens a file from the workspace in a tab.
 * @param {string} path absolute path inside the workspace
 * @param {{preview?: boolean, line?: number, column?: number, endLine?: number, endColumn?: number, selectLength?: number, focus?: boolean, activate?: boolean, recordRecent?: boolean, silent?: boolean}} options
 */
export async function openFile(path, options = {}) {
  const {
    preview = false, line, column, endLine, endColumn, selectLength = 0,
    focus = true, activate = true, recordRecent = true, silent = false,
  } = options;

  const workspace = state.workspace;
  if (!workspace) {
    if (!silent) toast.info('Open a folder first to browse and edit its files.');
    return null;
  }
  if (!path) return null;

  const existing = state.tabs.find((tab) => tab.path && tab.kind !== 'preview' && samePath(tab.path, path));
  if (existing) {
    if (!preview && existing.preview) {
      existing.preview = false;
      renderTabs();
    }
    if (activate) {
      await activateTab(existing.id, { focus, reveal: line ? { line, column, endLine, endColumn, selectLength } : null, recordRecent });
    }
    return existing;
  }

  let content;
  try {
    const result = await invoke('read_file', { root: workspace.root, path });
    content = result.content;
  } catch (error) {
    if (silent) {
      logOutput('warn', `Skipped ${basename(path)}: ${errorMessage(error)}`);
      logger.warn(`Could not restore tab ${path}`, error);
    } else {
      toast.error(`${basename(path)}: ${errorMessage(error)}`, { title: 'Could not open file' });
    }
    return null;
  }

  try {
    await ensureMonaco();
  } catch (error) {
    toast.error(errorMessage(error), { title: 'Editor engine unavailable' });
    return null;
  }

  // A preview tab replaces the currently active, unmodified preview tab.
  if (preview) {
    const candidate = state.tabs.find((tab) => tab.id === state.activeTabId && tab.preview && tab.kind !== 'preview' && !tab.dirty);
    if (candidate) {
      removeTabRecord(candidate.id);
      if (state.activeTabId === candidate.id) state.activeTabId = null;
    }
  }

  const tab = createTabObject({ kind: 'file', path, name: basename(path), preview, language: languageForPath(path) });
  let record;
  try {
    record = createRecord(tab, content);
  } catch (error) {
    toast.error(errorMessage(error), { title: 'Could not create editor buffer' });
    return null;
  }
  tab.savedVersionId = record.model.getAlternativeVersionId();
  record.savedVersionId = tab.savedVersionId;
  bindModel(tab, record);
  applyModelOptions(record);
  state.tabs.push(tab);
  emitTabsChanged('open');

  if (activate) {
    await activateTab(tab.id, { focus, reveal: line ? { line, column, endLine, endColumn, selectLength } : null, recordRecent });
  } else {
    renderTabs();
    updateStage();
  }
  return tab;
}

/** Creates a new untitled buffer inside the current workspace. */
export async function newUntitledFile() {
  if (!state.workspace) {
    toast.info('Open a folder to create and save files.');
    return null;
  }
  try {
    await ensureMonaco();
  } catch (error) {
    toast.error(errorMessage(error), { title: 'Editor engine unavailable' });
    return null;
  }
  untitledCounter += 1;
  const tab = createTabObject({ kind: 'untitled', path: null, name: `Untitled-${untitledCounter}`, preview: false, language: 'plaintext' });
  const record = createRecord(tab, '');
  tab.savedVersionId = record.model.getAlternativeVersionId();
  record.savedVersionId = tab.savedVersionId;
  bindModel(tab, record);
  applyModelOptions(record);
  state.tabs.push(tab);
  emitTabsChanged('open');
  await activateTab(tab.id, { focus: true });
  return tab;
}

// ---------------------------------------------------------------------------
// Activation + stage rendering
// ---------------------------------------------------------------------------

async function showPreviewTab(tab) {
  const workspace = state.workspace;
  let html = '';
  let error = null;
  const sourceTab = findTabByPath(tab.sourcePath);
  const sourceRecord = sourceTab ? getRecord(sourceTab.id) : null;
  if (sourceRecord && !sourceRecord.model.isDisposed()) {
    html = sourceRecord.model.getValue();
  } else if (workspace) {
    try {
      const result = await invoke('read_file', { root: workspace.root, path: tab.sourcePath });
      html = result.content;
    } catch (err) {
      error = errorMessage(err);
    }
  }
  if (getActiveTab()?.id !== tab.id) return;
  if (error) {
    bus.emit('preview:error', { message: error, sourcePath: tab.sourcePath });
  } else {
    bus.emit('preview:render', { tab, html, sourcePath: tab.sourcePath, root: workspace?.root ?? null });
  }
}

/**
 * Makes a tab active. `focus` focuses the editor; `reveal` moves the caret.
 */
export async function activateTab(tabId, { focus = true, reveal = null, recordRecent = true } = {}) {
  const tab = getTab(tabId);
  if (!tab) return false;

  if (state.activeTabId !== tabId) setState({ activeTabId: tabId });

  updateStage();
  renderTabs();

  if (tab.kind === 'preview') {
    detachModel();
    renderContextbar();
    updateStage();
    await showPreviewTab(tab);
  } else {
    try {
      await ensureMonaco();
    } catch (error) {
      toast.error(errorMessage(error), { title: 'Editor engine unavailable' });
      return false;
    }
    // The tab may have been closed while Monaco was loading.
    if (!getTab(tabId)) return false;
    updateStage();
    layoutEditor();
    const attached = attachModel(tabId);
    if (!attached) {
      renderContextbar();
      return false;
    }
    if (reveal) revealPosition({ ...reveal, focus });
    else if (focus) focusEditor();
    renderContextbar();
    renderTabs();
  }

  bus.emit('editor:active-changed', { tab });
  updateWindowTitle();

  if (recordRecent && tab.kind === 'file' && tab.path && state.workspace) {
    addRecentFile(state.workspace.root, tab.path).catch(() => {});
  }
  return true;
}

/** Re-activates the currently selected tab (after restore or layout changes). */
export async function focusActiveTab(focus = true) {
  const tab = getActiveTab();
  if (!tab) {
    detachModel();
    updateStage();
    renderTabs();
    renderContextbar();
    return;
  }
  await activateTab(tab.id, { focus, recordRecent: false });
}

// ---------------------------------------------------------------------------
// Saving
// ---------------------------------------------------------------------------

export async function saveTab(tabId, { silent = false } = {}) {
  const tab = getTab(tabId);
  if (!tab || tab.kind === 'preview') return true;
  const workspace = state.workspace;
  if (!workspace) {
    toast.info('Open a folder to save files.');
    return false;
  }
  if (!tab.path) return saveTabAs(tabId);

  const record = getRecord(tabId);
  if (!record) return false;
  try {
    await invoke('write_file', { root: workspace.root, path: tab.path, content: record.model.getValue() });
  } catch (error) {
    toast.error(_nameWithError(tab.name, error), { title: 'Could not save file' });
    logOutput('error', `Save failed for ${tab.relative}: ${errorMessage(error)}`);
    return false;
  }
  record.savedVersionId = record.model.getAlternativeVersionId();
  tab.savedVersionId = record.savedVersionId;
  tab.dirty = false;
  tab.preview = false;
  emitTabsChanged('saved');
  renderTabs();
  renderContextbar();
  updateWindowTitle();
  bus.emit('file:saved', { path: tab.path, tabId: tab.id });
  logOutput('success', `Saved ${tab.relative}`);
  if (!silent) toast.success(`Saved ${tab.name}`, { duration: 2000 });
  return true;
}

function _nameWithError(name, error) {
  return `${name}: ${errorMessage(error)}`;
}

export async function saveActiveTab(options = {}) {
  const tab = getActiveTab();
  if (!tab) return false;
  return saveTab(tab.id, options);
}

export async function saveAllTabs({ silent = false, promptUntitled = true } = {}) {
  const dirtyTabs = state.tabs.filter((tab) => tab.dirty && tab.kind !== 'preview');
  if (dirtyTabs.length === 0) {
    if (!silent) toast.info('There are no unsaved changes.');
    return true;
  }
  for (const tab of dirtyTabs) {
    if (!tab.path) {
      if (!promptUntitled) return false;
      const saved = await saveTabAs(tab.id);
      if (!saved) return false;
    } else {
      const ok = await saveTab(tab.id, { silent: true });
      if (!ok) return false;
    }
  }
  if (!silent) toast.success(dirtyTabs.length === 1 ? 'Saved 1 file.' : `Saved ${dirtyTabs.length} files.`);
  return true;
}

/** Resolves a user-entered path relative to the workspace root. */
function resolveWorkspacePath(input) {
  const raw = String(input ?? '').trim();
  if (!raw) throw new Error('Enter a file path.');
  return isWindows ? raw.replace(/\//g, '\\') : raw.replace(/\\/g, '/');
}

export async function saveTabAs(tabId) {
  const tab = getTab(tabId);
  if (!tab || tab.kind === 'preview') return false;
  const workspace = state.workspace;
  if (!workspace) {
    toast.info('Open a folder to save files.');
    return false;
  }
  const record = getRecord(tabId);
  if (!record) return false;

  const suggested = tab.path
    ? relativeTo(workspace.root, tab.path)
    : `${tab.name}.txt`;
  const content = record.model.getValue();
  let savedPath = null;

  const input = el('input', {
    type: 'text',
    class: 'field__input',
    value: suggested,
    placeholder: 'e.g. src/notes.md',
    spellcheck: 'false',
    autocomplete: 'off',
    autofocus: true,
  });

  const result = await openDialog({
    title: 'Save As',
    subtitle: 'Save a copy inside the current workspace.',
    iconName: 'save',
    body: el('div', { class: 'field' },
      el('label', { class: 'field__label', text: 'File path relative to the workspace root' }),
      input,
      el('div', { class: 'field__hint', text: 'The destination folder must already exist inside the workspace. The file is added to the workspace and opened in a pinned tab.' }),
    ),
    actions: [
      { label: 'Cancel', variant: 'text', value: null },
      {
        label: 'Save',
        variant: 'filled',
        icon: 'save',
        onClick: async () => {
          const entered = String(input.value ?? '').trim();
          if (!entered) throw new Error('Enter a file path.');
          const root = state.workspace?.root;
          if (!root) throw new Error('The workspace was closed.');
          const candidate = isWindows
            ? `${root.replace(/[\\/]+$/, '')}\\${entered.replace(/^[\\/]+/, '').replace(/\//g, '\\')}`
            : `${root.replace(/[\\/]+$/, '')}/${entered.replace(/^[\\/]+/, '')}`;
          // Normalise simple relative segments for display; Rust validates the rest.
          const absolute = normalizeForComparison(candidate);
          if (!isPathInside(root, absolute)) throw new Error('The path must stay inside the workspace root.');
          try {
            await invoke('write_file', { root, path: absolute, content });
          } catch (error) {
            throw new Error(errorMessage(error));
          }
          savedPath = absolute;
          return 'saved';
        },
      },
    ],
  });

  if (result !== 'saved' || !savedPath) return false;
  if (tab.path && samePath(tab.path, savedPath)) {
    // Overwrote itself through the Save As dialog: mark clean.
    record.savedVersionId = record.model.getAlternativeVersionId();
    tab.savedVersionId = record.savedVersionId;
    tab.dirty = false;
    emitTabsChanged('saved');
    renderTabs();
    renderContextbar();
    toast.success(`Saved ${tab.name}`, { duration: 2000 });
    return true;
  }

  const wasActive = state.activeTabId === tabId;
  removeTabRecord(tabId);
  if (wasActive) state.activeTabId = null;
  emitTabsChanged('saved');
  const opened = await openFile(savedPath, { preview: false, focus: true, activate: true });
  if (!opened) return false;
  logOutput('success', `Saved ${opened.relative}`);
  toast.success(`Saved as ${opened.name}`, { duration: 2200 });
  await refreshFileIndex();
  return true;
}

function normalizeForComparison(path) {
  // Collapse "." and ".." segments for the containment check only. The real
  // confinement check happens in Rust when the command runs.
  const parts = String(path).replace(/\\/g, '/').split('/');
  const output = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') { output.pop(); continue; }
    output.push(part);
  }
  const prefix = /^[A-Za-z]:$/.test(output[0] ?? '') ? `${output.shift()}/` : '/';
  const joined = `${prefix}${output.join('/')}`;
  return isWindows ? joined.replace(/\//g, '\\') : joined;
}

function refreshFileIndex() {
  return import('../workspace/manager.js').then((m) => m.refreshFileIndex?.()).catch(() => {});
}

// ---------------------------------------------------------------------------
// Closing
// ---------------------------------------------------------------------------

async function promptSaveForClose(tab) {
  const choice = await openDialog({
    title: `Save changes to "${tab.name}"?`,
    subtitle: "Your changes will be lost if you don't save them.",
    iconName: 'save',
    size: 'sm',
    body: el('div', { class: 'dialog__message', text: 'This file has unsaved changes. Do you want to save it before closing?' }),
    actions: [
      { label: 'Cancel', variant: 'text', value: 'cancel', autofocus: true },
      { label: "Don't Save", variant: 'text', value: 'discard' },
      { label: 'Save', variant: 'filled', icon: 'save', value: 'save' },
    ],
  });
  return choice ?? 'cancel';
}

/**
 * Closes one tab. Prompts to save when dirty unless `force` is set.
 * Returns true when the tab was closed.
 */
export async function closeTab(tabId, { force = false, prompt = true, remember = true } = {}) {
  const tab = getTab(tabId);
  if (!tab) return true;

  if (tab.dirty && !force && prompt && tab.kind !== 'preview') {
    const choice = await promptSaveForClose(tab);
    if (choice === 'cancel') return false;
    if (choice === 'save') {
      const saved = await saveTab(tabId, { silent: true });
      if (!saved) return false;
    }
  }

  if (remember && tab.kind === 'file' && tab.path) {
    state.closedTabs = state.closedTabs.filter((entry) => !samePath(entry.path, tab.path));
    state.closedTabs.push({ path: tab.path, name: tab.name, relative: tab.relative });
    if (state.closedTabs.length > 25) state.closedTabs.shift();
  }

  const wasActive = state.activeTabId === tabId;
  const index = state.tabs.findIndex((item) => item.id === tabId);
  removeTabRecord(tabId);
  emitTabsChanged('close');

  if (wasActive) {
    const next = state.tabs[Math.min(index, state.tabs.length - 1)] ?? null;
    if (next) {
      await activateTab(next.id, { focus: true, recordRecent: false });
    } else {
      state.activeTabId = null;
      setState({ activeTabId: null });
      detachModel();
      updateStage();
      renderTabs();
      renderContextbar();
      bus.emit('editor:active-changed', { tab: null });
      updateWindowTitle();
    }
  } else {
    renderTabs();
    renderContextbar();
    updateStage();
  }
  return true;
}

export async function closeActiveTab() {
  const tab = getActiveTab();
  if (!tab) return false;
  return closeTab(tab.id);
}

/** Closes a list of tabs, prompting once for any dirty ones. */
async function closeMany(tabIds, { force = false, prompt = true } = {}) {
  if (!force && prompt) {
    const dirty = tabIds.map(getTab).filter((tab) => tab && tab.dirty && tab.kind !== 'preview');
    if (dirty.length > 0) {
      const names = dirty.map((tab) => tab.name);
      const choice = await openDialog({
        title: dirty.length === 1 ? `Save changes to "${dirty[0].name}"?` : `Save changes to ${dirty.length} files?`,
        iconName: 'save',
        size: 'sm',
        body: el('div', { class: 'dialog__message' },
          el('div', { text: 'The following files have unsaved changes:' }),
          el('ul', { style: { margin: '8px 0 0', paddingLeft: '18px', lineHeight: '1.7' } },
            ...names.slice(0, 8).map((name) => el('li', { text: name })),
            names.length > 8 ? el('li', { text: `…and ${names.length - 8} more` }) : null,
          ),
        ),
        actions: [
          { label: 'Cancel', variant: 'text', value: 'cancel', autofocus: true },
          { label: "Don't Save", variant: 'text', value: 'discard' },
          { label: 'Save All', variant: 'filled', icon: 'save', value: 'save' },
        ],
      });
      if (!choice || choice === 'cancel') return false;
      if (choice === 'save') {
        for (const tab of dirty) {
          const saved = await saveTab(tab.id, { silent: true });
          if (!saved) return false;
        }
      }
    }
  }
  for (const id of tabIds) {
    await closeTab(id, { force: true, remember: true });
  }
  return true;
}

export function closeOtherTabs(tabId) {
  const ids = state.tabs.filter((tab) => tab.id !== tabId).map((tab) => tab.id);
  return closeMany(ids);
}

export function closeAllTabs() {
  return closeMany(state.tabs.map((tab) => tab.id));
}

export function closeSavedTabs() {
  const ids = state.tabs.filter((tab) => !tab.dirty).map((tab) => tab.id);
  return closeMany(ids, { force: true });
}

export async function reopenClosedTab() {
  const entry = state.closedTabs.pop();
  if (!entry) {
    toast.info('There are no recently closed editors to restore.');
    return null;
  }
  notify('closedTabs');
  return openFile(entry.path, { preview: false, focus: true });
}

/** Removes all tabs without prompting. Used when switching/closing workspaces. */
export function resetTabs() {
  detachModel();
  for (const tab of [...state.tabs]) disposeRecord(tab.id);
  state.tabs = [];
  state.activeTabId = null;
  state.closedTabs = [];
  bus.emit('preview:clear');
  updateStage();
  renderTabs();
  renderContextbar();
  emitTabsChanged('reset');
  bus.emit('editor:active-changed', { tab: null });
  updateWindowTitle();
}

// ---------------------------------------------------------------------------
// Path mutations (called by explorer / search actions)
// ---------------------------------------------------------------------------

export async function handlePathsDeleted(paths) {
  const targets = state.tabs.filter((tab) => paths.some((path) =>
    (tab.kind === 'file' && tab.path && isPathInside(path, tab.path)) ||
    (tab.kind === 'preview' && tab.sourcePath && isPathInside(path, tab.sourcePath)))).map((tab) => tab.id);
  for (const id of targets) await closeTab(id, { force: true, remember: false });
  return targets.length;
}

export async function handlePathsRenamed(renames) {
  // renames: Array<{ oldPath, newPath }>
  let touchedActivePreview = false;
  for (const tab of [...state.tabs]) {
    const mapping = renames.find(({ oldPath }) => tab.path && (samePath(tab.path, oldPath) || isPathInside(oldPath, tab.path)));
    if (!mapping) continue;
    if (tab.kind === 'preview') {
      if (tab.sourcePath && (samePath(tab.sourcePath, mapping.oldPath) || isPathInside(mapping.oldPath, tab.sourcePath))) {
        const suffix = tab.sourcePath.slice(mapping.oldPath.length);
        tab.sourcePath = `${mapping.newPath}${suffix}`;
        if (tab.id === state.activeTabId) touchedActivePreview = true;
      }
      continue;
    }
    const suffix = tab.path.slice(mapping.oldPath.length);
    const newPath = `${mapping.newPath}${suffix}`;
    const record = getRecord(tab.id);
    if (!record) continue;
    const wasDirty = tab.dirty;
    tab.path = newPath;
    tab.name = basename(newPath);
    tab.relative = relativeFor(newPath);
    tab.language = languageForPath(newPath);
    const newRecord = rebaseRecord(tab.id, newPath, tab.language);
    if (newRecord) {
      bindModel(tab, newRecord);
      applyModelOptions(newRecord);
      newRecord.savedVersionId = wasDirty ? -1 : newRecord.model.getAlternativeVersionId();
      tab.savedVersionId = wasDirty ? -1 : newRecord.savedVersionId;
      tab.dirty = wasDirty;
      if (tab.id === state.activeTabId) {
        attachModel(tab.id);
      }
    }
    renderTabs();
    renderContextbar();
  }
  if (touchedActivePreview) await showPreviewTab(getActiveTab());
  emitTabsChanged('renamed');
  updateWindowTitle();
}

/**
 * Reloads clean (non-dirty) open tabs from disk, e.g. after Replace in Files.
 * Dirty buffers are left untouched and will overwrite disk on next save.
 */
export async function reloadCleanTabs(paths = null) {
  const workspace = state.workspace;
  if (!workspace) return 0;
  let reloaded = 0;
  for (const tab of [...state.tabs]) {
    if (tab.kind !== 'file' || tab.dirty || !tab.path) continue;
    if (paths && !paths.some((path) => samePath(path, tab.path))) continue;
    try {
      const result = await invoke('read_file', { root: workspace.root, path: tab.path });
      const record = getRecord(tab.id);
      if (!record) continue;
      suspendedDirty.add(tab.id);
      const model = record.model;
      const viewState = model === getEditor()?.getModel() ? getEditor().saveViewState() : null;
      if (model.getValue() !== result.content) {
        model.setValue(result.content);
      }
      record.savedVersionId = model.getAlternativeVersionId();
      tab.savedVersionId = record.savedVersionId;
      if (viewState && model === getEditor()?.getModel()) {
        try { getEditor().restoreViewState(viewState); } catch { /* ignore */ }
      }
      suspendedDirty.delete(tab.id);
      tab.dirty = false;
      reloaded += 1;
    } catch (error) {
      suspendedDirty.delete(tab.id);
      logger.warn(`Could not reload ${tab.path} after replace`, error);
    }
  }
  if (reloaded > 0) {
    emitTabsChanged('reloaded');
    renderTabs();
    updateWindowTitle();
  }
  return reloaded;
}

// ---------------------------------------------------------------------------
// Restore / persistence helpers
// ---------------------------------------------------------------------------

export function serializeTabs() {
  const fileTabs = state.tabs.filter((tab) => tab.kind === 'file' && tab.path);
  const active = getActiveTab();
  const directActive = active && active.kind !== 'preview' ? active.id : null;
  const previewSource = active && active.kind === 'preview' ? active.sourcePath : null;
  let activePath = null;
  if (directActive) activePath = getTab(directActive)?.path ?? null;
  else if (previewSource) activePath = previewSource;
  return {
    version: 1,
    tabs: fileTabs.map((tab) => ({
      path: tab.path,
      name: tab.name,
      relative: tab.relative,
      active: tab.path === activePath,
    })),
    activeTab: activePath,
  };
}

/**
 * Restores tabs from `.stratum/workspace.json`. Missing files are skipped with
 * a warning in the Output panel instead of failing the whole restore.
 */
export async function restoreTabs(saved) {
  if (!state.workspace || !saved || !Array.isArray(saved.tabs) || saved.tabs.length === 0) {
    state.activeTabId = null;
    updateStage();
    renderTabs();
    renderContextbar();
    bus.emit('editor:active-changed', { tab: null });
    updateWindowTitle();
    return 0;
  }
  restoring = true;
  let restored = 0;
  let activeToOpen = null;
  try {
    for (const entry of saved.tabs) {
      if (!entry?.path) continue;
      const tab = await openFile(entry.path, { preview: false, activate: false, silent: true, recordRecent: false });
      if (!tab) continue;
      restored += 1;
      if (entry.active || (saved.activeTab && samePath(saved.activeTab, entry.path))) activeToOpen = tab.id;
    }
  } finally {
    restoring = false;
  }
  if (activeToOpen) {
    await activateTab(activeToOpen, { focus: false, recordRecent: false });
  } else if (state.tabs.length > 0) {
    await activateTab(state.tabs[0].id, { focus: false, recordRecent: false });
  } else {
    state.activeTabId = null;
    updateStage();
  }
  emitTabsChanged('restored');
  return restored;
}

export function isRestoringTabs() {
  return restoring;
}

// ---------------------------------------------------------------------------
// Rendering: tab strip
// ---------------------------------------------------------------------------

function tabTooltip(tab) {
  if (tab.kind === 'untitled') return `${tab.name} (unsaved buffer)`;
  if (tab.kind === 'preview') return `Preview of ${tab.sourcePath}`;
  return tab.path ?? tab.name;
}

function renderTabs() {
  const strip = document.getElementById('tab-strip');
  const actions = document.getElementById('tab-actions');
  if (!strip) return;

  replace(strip, ...state.tabs.map((tab) => buildTabElement(tab)));
  renderTabActions(actions);

  const activeEl = strip.querySelector('.tab.is-active');
  if (activeEl) activeEl.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

function buildTabElement(tab) {
  const active = tab.id === state.activeTabId;
  const iconName = tab.kind === 'preview' ? 'visibility' : fileIcon(tab.name);
  const node = el('div', {
    class: ['tab', active ? 'is-active' : '', tab.preview ? 'is-preview' : '', tab.dirty ? 'is-dirty' : ''].filter(Boolean).join(' '),
    role: 'tab',
    'aria-selected': String(active),
    tabindex: active ? '0' : '-1',
    draggable: 'true',
    title: tabTooltip(tab),
    dataset: { tabId: tab.id },
  },
  el('span', { class: 'tab__icon' }, icon(iconName, { size: 'sm' })),
  el('span', { class: 'tab__name', text: tab.name }),
  el('button', {
    type: 'button',
    class: 'tab__close',
    'aria-label': `Close ${tab.name}`,
    title: tab.dirty ? 'Unsaved changes — click to close' : 'Close',
    dataset: { closeTab: tab.id },
  }, icon('close', { size: 'sm' })));

  node.addEventListener('click', (event) => {
    if (event.target.closest('.tab__close')) {
      event.stopPropagation();
      closeTab(tab.id);
      return;
    }
    if (tab.id === state.activeTabId) {
      // Clicking the active preview tab keeps it as-is; double-click pins it.
      if (tab.preview) return;
      focusEditorOrPreview(tab);
      return;
    }
    activateTab(tab.id, { focus: true });
  });

  node.addEventListener('dblclick', (event) => {
    if (event.target.closest('.tab__close')) return;
    if (tab.preview) {
      tab.preview = false;
      emitTabsChanged('pinned');
      renderTabs();
      renderContextbar();
    }
  });

  node.addEventListener('auxclick', (event) => {
    if (event.button === 1) {
      event.preventDefault();
      closeTab(tab.id);
    }
  });

  node.addEventListener('contextmenu', (event) => {
    event.preventDefault();
    event.stopPropagation();
    showTabContextMenu(tab, event.clientX, event.clientY);
  });

  node.addEventListener('dragstart', (event) => {
    if (event.target.closest('.tab__close')) {
      event.preventDefault();
      return;
    }
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', tab.id);
    node.classList.add('is-dragging');
    dragState = { tabId: tab.id };
  });

  node.addEventListener('dragend', () => {
    node.classList.remove('is-dragging');
    clearDropIndicators();
    dragState = null;
  });

  node.addEventListener('dragover', (event) => {
    if (!dragState || dragState.tabId === tab.id) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    const rect = node.getBoundingClientRect();
    const before = event.clientX < rect.left + rect.width / 2;
    clearDropIndicators(node);
    node.classList.add(before ? 'is-drop-before' : 'is-drop-after');
    dropIndicator = { tabId: tab.id, before };
  });

  node.addEventListener('dragleave', () => {
    node.classList.remove('is-drop-before', 'is-drop-after');
  });

  node.addEventListener('drop', (event) => {
    if (!dragState) return;
    event.preventDefault();
    const rect = node.getBoundingClientRect();
    const before = event.clientX < rect.left + rect.width / 2;
    reorderTabs(dragState.tabId, tab.id, before);
    clearDropIndicators();
  });

  return node;
}

let dragState = null;
let dropIndicator = null;

function clearDropIndicators(except = null) {
  const strip = document.getElementById('tab-strip');
  if (!strip) return;
  for (const node of strip.querySelectorAll('.tab')) {
    if (node !== except) node.classList.remove('is-drop-before', 'is-drop-after');
  }
}

function reorderTabs(sourceId, targetId, before) {
  if (!sourceId || sourceId === targetId) return;
  const fromIndex = state.tabs.findIndex((tab) => tab.id === sourceId);
  const targetTab = state.tabs.find((tab) => tab.id === targetId);
  if (fromIndex < 0 || !targetTab) return;
  const [moved] = state.tabs.splice(fromIndex, 1);
  const targetIndex = state.tabs.findIndex((tab) => tab.id === targetId);
  state.tabs.splice(before ? targetIndex : targetIndex + 1, 0, moved);
  emitTabsChanged('reorder');
  renderTabs();
}

function focusEditorOrPreview(tab) {
  if (tab.kind === 'preview') {
    document.querySelector('.preview-frame')?.focus?.();
  } else {
    focusEditor();
  }
}

function renderTabActions(container) {
  if (!container) return;
  const tab = getActiveTab();
  const isHtml = tab && tab.kind === 'file' && /\.html?$/i.test(tab.name);
  const buttons = [
    iconButton('note_add', {
      label: 'New file', tooltip: 'New file (Ctrl+N)', size: 'sm',
      onClick: () => bus.emit('command:request', { id: 'file.new' }),
    }),
  ];
  if (isHtml) {
    buttons.push(iconButton('visibility', {
      label: 'Preview HTML', tooltip: 'Preview HTML in STRATUM', size: 'sm',
      onClick: () => bus.emit('command:request', { id: 'preview.openActive' }),
    }));
  }
  buttons.push(iconButton('more_horiz', {
    label: 'More editor actions', tooltip: 'More editor actions', size: 'sm',
    onClick: (event) => showEditorMoreMenu(event),
  }));
  replace(container, ...buttons);
}

function showEditorMoreMenu(event) {
  const rect = event.currentTarget.getBoundingClientRect();
  const tab = getActiveTab();
  const hasTabs = state.tabs.length > 0;
  showContextMenu([
    { label: 'New File', icon: 'note_add', shortcut: 'Ctrl+N', onClick: () => bus.emit('command:request', { id: 'file.new' }) },
    { type: 'separator' },
    { label: 'Save', icon: 'save', shortcut: 'Ctrl+S', disabled: !tab || tab.kind === 'preview', onClick: () => saveActiveTab() },
    { label: 'Save As…', icon: 'save_as', shortcut: 'Ctrl+Shift+S', disabled: !tab || tab.kind === 'preview', onClick: () => tab && saveTabAs(tab.id) },
    { label: 'Save All', icon: 'save', disabled: !hasTabs, onClick: () => saveAllTabs() },
    { type: 'separator' },
    { label: 'Reopen Closed Editor', icon: 'undo', shortcut: 'Ctrl+Shift+T', disabled: state.closedTabs.length === 0, onClick: () => reopenClosedTab() },
    { label: 'Close', icon: 'close', shortcut: 'Ctrl+W', disabled: !tab, onClick: () => closeActiveTab() },
    { label: 'Close Others', icon: 'tab_close', disabled: state.tabs.length < 2, onClick: () => tab && closeOtherTabs(tab.id) },
    { label: 'Close Saved', icon: 'done_all', disabled: !hasTabs, onClick: () => closeSavedTabs() },
    { label: 'Close All', icon: 'close', disabled: !hasTabs, onClick: () => closeAllTabs() },
  ], { x: rect.right - 220, y: rect.bottom + 4, ariaLabel: 'Editor actions' });
}

function showTabContextMenu(tab, x, y) {
  const isHtml = tab.kind === 'file' && /\.html?$/i.test(tab.name);
  const items = [
    { label: 'Close', icon: 'close', shortcut: 'Ctrl+W', onClick: () => closeTab(tab.id) },
    { label: 'Close Others', icon: 'tab_close', disabled: state.tabs.length < 2, onClick: () => closeOtherTabs(tab.id) },
    { label: 'Close Saved', icon: 'done_all', onClick: () => closeSavedTabs() },
    { label: 'Close All', icon: 'close', onClick: () => closeAllTabs() },
    { type: 'separator' },
  ];
  if (tab.kind === 'preview') {
    items.push({ label: 'Edit Source', icon: 'edit', onClick: () => openFile(tab.sourcePath, { preview: false, focus: true }) });
  } else {
    items.push({ label: isHtml ? 'Preview HTML' : 'Preview HTML (HTML files only)', icon: 'visibility', disabled: !isHtml, onClick: () => isHtml && openPreviewForPath(tab.path) });
    items.push({ label: 'Save', icon: 'save', disabled: tab.kind === 'preview', onClick: () => saveTab(tab.id) });
    items.push({ label: 'Save As…', icon: 'save_as', disabled: tab.kind === 'preview', onClick: () => saveTabAs(tab.id) });
    if (tab.preview) {
      items.push({ label: 'Keep Open (Pin)', icon: 'keep', onClick: () => { tab.preview = false; emitTabsChanged('pinned'); renderTabs(); renderContextbar(); } });
    }
  }
  items.push({ type: 'separator' });
  if (tab.kind === 'file' && tab.path) {
    items.push({ label: 'Copy Path', icon: 'content_copy', onClick: () => copyText(tab.path) });
    items.push({ label: 'Copy Relative Path', icon: 'content_copy', onClick: () => copyText(tab.relative) });
    items.push({ label: 'Reveal in Explorer', icon: 'folder_open', onClick: () => bus.emit('explorer:reveal', { path: tab.path }) });
  }
  showContextMenu(items, { x, y, ariaLabel: `Tab actions for ${tab.name}` });
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success('Copied to clipboard.', { duration: 1600 });
  } catch {
    toast.error('The clipboard is not available.');
  }
}

/** Adds (or focuses) a pinned HTML preview tab for `path`. */
export async function openPreviewForPath(path) {
  const workspace = state.workspace;
  if (!workspace) {
    toast.info('Open a folder first to preview HTML files.');
    return null;
  }
  if (!/\.html?$/i.test(path)) {
    toast.info('HTML preview is available for .html and .htm files.');
    return null;
  }
  const existing = state.tabs.find((tab) => tab.kind === 'preview' && tab.sourcePath && samePath(tab.sourcePath, path));
  if (existing) {
    await activateTab(existing.id, { focus: true });
    return existing;
  }
  const tab = {
    id: `tab-${++counter}`,
    kind: 'preview',
    path: null,
    sourcePath: path,
    name: `${basename(path)} Preview`,
    relative: relativeFor(path),
    language: 'html',
    preview: false,
    dirty: false,
    savedVersionId: null,
  };
  // Make room: a pinned preview tab counts as its own tab; existing files stay.
  state.tabs.push(tab);
  emitTabsChanged('open');
  await activateTab(tab.id, { focus: false });
  return tab;
}

// ---------------------------------------------------------------------------
// Rendering: context bar (breadcrumbs + document actions)
// ---------------------------------------------------------------------------

function crumb(iconName, label, title, onClick) {
  return el(onClick ? 'button' : 'span', {
    type: onClick ? 'button' : null,
    class: 'breadcrumbs__item',
    title: title ?? label,
    onClick: onClick ?? null,
    style: onClick ? { cursor: 'pointer', background: 'transparent' } : null,
  }, iconName ? icon(iconName, { size: 'sm' }) : null, el('span', { text: label }));
}

function buildBreadcrumbs(tab) {
  const nodes = [];
  const workspace = state.workspace;
  const sep = () => icon('chevron_right', { size: 'sm', className: 'breadcrumbs__sep' });

  if (workspace) {
    nodes.push(crumb('layers', workspace.name, workspace.root, () => bus.emit('explorer:reveal', { path: workspace.root })));
    const relative = tab.kind === 'preview' ? relativeTo(workspace.root, tab.sourcePath) : (tab.path ? relativeTo(workspace.root, tab.path) : '');
    const parts = relative ? relative.split('/').filter(Boolean) : [];
    let accumulated = workspace.root;
    parts.forEach((part, index) => {
      accumulated = `${accumulated.replace(/[\\/]+$/, '')}${isWindows ? '\\' : '/'}${part}`;
      const isLast = index === parts.length - 1;
      const isDirectory = !isLast || tab.kind === 'preview';
      nodes.push(sep());
      if (isDirectory) {
        nodes.push(crumb(null, part, accumulated, () => bus.emit('explorer:reveal', { path: accumulated })));
      } else {
        nodes.push(crumb(tab.kind === 'untitled' ? 'draft' : fileIcon(tab.name), part, tab.path));
      }
    });
    if (tab.kind === 'preview') {
      nodes.push(sep());
      nodes.push(crumb('visibility', 'Preview', 'HTML preview'));
    }
  } else {
    nodes.push(crumb(fileIcon(tab.name), tab.name));
  }
  return nodes;
}

function buildContextActions(tab) {
  const actions = [];
  const isHtml = tab.kind === 'file' && /\.html?$/i.test(tab.name);

  actions.push(el('span', { class: 'doc-language', text: languageLabel(tab.language), title: 'Language mode' }));

  if (isHtml) {
    actions.push(el('button', {
      type: 'button', class: 'contextbar__action', title: 'Preview this HTML file inside STRATUM',
      onClick: () => openPreviewForPath(tab.path),
    }, icon('visibility', { size: 'sm' }), el('span', { text: 'Preview' })));
  }
  if (tab.kind === 'preview') {
    actions.push(el('button', {
      type: 'button', class: 'contextbar__action', title: 'Edit the HTML source',
      onClick: () => openFile(tab.sourcePath, { preview: false, focus: true }),
    }, icon('edit', { size: 'sm' }), el('span', { text: 'Edit Source' })));
  }
  if (tab.kind === 'file' && tab.preview) {
    actions.push(iconButton('keep', {
      size: 'sm', label: 'Keep tab open', tooltip: 'Pin preview tab',
      onClick: () => { tab.preview = false; emitTabsChanged('pinned'); renderTabs(); renderContextbar(); },
    }));
  }
  if (tab.path) {
    actions.push(iconButton('content_copy', {
      size: 'sm', label: 'Copy path', tooltip: 'Copy full path',
      onClick: () => copyText(tab.path),
    }));
  }
  if (tab.kind !== 'untitled' && tab.path) {
    actions.push(iconButton('folder_open', {
      size: 'sm', label: 'Reveal in explorer', tooltip: 'Reveal in Explorer',
      onClick: () => bus.emit('explorer:reveal', { path: tab.path }),
    }));
  }
  return actions;
}

function renderContextbar() {
  const bar = document.getElementById('editor-contextbar');
  const crumbs = document.getElementById('breadcrumbs');
  const actions = document.getElementById('contextbar-actions');
  if (!bar || !crumbs || !actions) return;
  const tab = getActiveTab();
  if (!tab) {
    bar.hidden = true;
    replace(crumbs);
    replace(actions);
    return;
  }
  bar.hidden = false;
  replace(crumbs, ...buildBreadcrumbs(tab));
  replace(actions, ...buildContextActions(tab));
}

// ---------------------------------------------------------------------------
// Wiring
// ---------------------------------------------------------------------------

export function initTabs() {
  if (initialized) return;
  initialized = true;

  // Static empty-editor buttons.
  document.getElementById('empty-new-file')?.addEventListener('click', () => bus.emit('command:request', { id: 'file.new' }));
  document.getElementById('empty-open-file')?.addEventListener('click', async () => {
    const file = await pickFile({ title: 'Open File' }).catch(() => null);
    if (!file) return;
    if (state.workspace && isPathInside(state.workspace.root, file)) {
      openFile(file, { preview: false, focus: true });
    } else {
      toast.warning('That file is outside the current workspace. Open its containing folder to edit it.');
    }
  });
  document.getElementById('empty-quick-open')?.addEventListener('click', () => bus.emit('command:request', { id: 'workbench.quickOpen' }));

  // Commands emitted by other modules / shortcuts.
  bus.on('command:request', ({ id }) => {
    import('../core/commands.js').then(({ executeCommand }) => executeCommand(id));
  });

  bus.on('editor:open-file', (payload) => {
    if (!payload?.path) return;
    openFile(payload.path, payload);
  });

  bus.on('editor:reveal-position', async ({ tabId, path, line, column, endLine, endColumn, selectLength, focus = true }) => {
    let tab = tabId ? getTab(tabId) : path ? findTabByPath(path) : getActiveTab();
    if (!tab && path) tab = await openFile(path, { preview: false, activate: false, silent: true });
    if (!tab) return;
    if (state.activeTabId !== tab.id) await activateTab(tab.id, { focus: false });
    if (tab.kind === 'preview') return;
    revealPosition({ line, column, endLine, endColumn, selectLength, focus });
  });

  // Preview toolbar requests.
  bus.on('preview:edit-source', ({ path }) => {
    if (path) openFile(path, { preview: false, focus: true });
  });
  bus.on('preview:reload-request', () => {
    const tab = getActiveTab();
    if (tab?.kind === 'preview') showPreviewTab(tab);
  });

  // Tab-level commands are registered in editor/actions.js (imported by lifecycle).
  window.addEventListener('resize', () => layoutEditor());
}

// Re-export for callers that only need marker resolution.
export { resolveMarkerOwner };
