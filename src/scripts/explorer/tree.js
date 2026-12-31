/**
 * Lazy file tree renderer for the Explorer.
 *
 * Directories are fetched on demand through Rust (`list_directory`) and
 * cached per path. The module owns selection, expansion, inline create/rename
 * editors, keyboard navigation, drag & drop and the tree context-menu trigger.
 * All mutating operations live in `file-actions.js`.
 */
import { state, notify } from '../core/state.js';
import { bus } from '../core/events.js';
import { invoke } from '../core/tauri.js';
import { basename, dirname, joinPath, samePath, isPathInside, relativeTo } from '../core/paths.js';
import { el, icon, replace } from '../ui/dom.js';
import { notify as toast } from '../ui/notifications.js';
import { errorMessage } from '../ui/format.js';
import { fileIcon } from '../ui/file-icons.js';

/** dirPath -> { entries, loaded, loading, error, token } */
const dirCache = new Map();
let treeEl = null;
let editing = null;
let dragPath = null;
let dropTarget = null;

function ws() {
  return state.workspace;
}

function excludes() {
  return ws()?.settings?.explorer?.excludes ?? [];
}

function showHidden() {
  return Boolean(ws()?.settings?.explorer?.showHidden);
}

export function getRootEntries() {
  const workspace = ws();
  if (!workspace) return [];
  return dirCache.get(workspace.root)?.entries ?? [];
}

// ---------------------------------------------------------------------------
// Loading
// ---------------------------------------------------------------------------

async function loadDir(dir) {
  const workspace = ws();
  if (!workspace) return null;
  const root = workspace.root;
  const previous = dirCache.get(dir);
  const token = (previous?.token ?? 0) + 1;
  dirCache.set(dir, { ...(previous ?? {}), loading: true, error: null, token });
  try {
    const entries = await invoke('list_directory', {
      root,
      dir,
      showHidden: showHidden(),
      excludes: excludes(),
    });
    const current = dirCache.get(dir);
    if (!current || current.token !== token) return null;
    dirCache.set(dir, {
      entries: Array.isArray(entries) ? entries : [],
      loaded: true,
      loading: false,
      error: null,
      token,
    });
    return dirCache.get(dir).entries;
  } catch (error) {
    const current = dirCache.get(dir);
    if (!current || current.token !== token) return null;
    dirCache.set(dir, {
      entries: [],
      loaded: false,
      loading: false,
      error: errorMessage(error),
      token,
    });
    return null;
  }
}

/** Clears caches and loads the root + previously expanded folders. */
export async function attachWorkspace(expandedPaths = []) {
  const workspace = ws();
  dirCache.clear();
  editing = null;
  dragPath = null;
  dropTarget = null;
  state.tree.expanded = new Set();
  state.tree.selectedPath = null;
  state.tree.clipboard = null;
  if (!workspace) {
    renderTree();
    return;
  }
  await loadDir(workspace.root);
  const valid = [...new Set((expandedPaths ?? []).filter((entry) => typeof entry === 'string'))]
    .filter((dir) => dir && !samePath(dir, workspace.root) && isPathInside(workspace.root, dir))
    .sort((a, b) => a.length - b.length);
  for (const dir of valid) {
    if (!ws() || ws().root !== workspace.root) return;
    const entries = await loadDir(dir);
    if (entries !== null) state.tree.expanded.add(dir);
  }
  renderTree();
  notify('tree');
}

/** Resets tree state when the workspace is closed. */
export function resetTree() {
  dirCache.clear();
  editing = null;
  dragPath = null;
  dropTarget = null;
  state.tree.expanded = new Set();
  state.tree.selectedPath = null;
  state.tree.clipboard = null;
  treeEl = null;
  const statusEl = document.getElementById('explorer-status');
  if (statusEl) replace(statusEl);
  notify('tree');
}

/**
 * Reloads the given directories (or root + every expanded directory) from disk
 * and re-renders. Folders that disappeared are collapsed automatically.
 */
export async function refreshTreeDirs(dirs = null, { keepExtra = true } = {}) {
  const workspace = ws();
  if (!workspace) return;
  const root = workspace.root;
  const targetSet = new Set([root, ...state.tree.expanded]);
  if (Array.isArray(dirs) && keepExtra) {
    for (const dir of dirs) if (dir) targetSet.add(dir);
  }
  const explicit = new Set((dirs ?? []).filter(Boolean).map((dir) => dir.toLowerCase()));
  const targets = [...targetSet].filter((dir) => {
    if (samePath(dir, root)) return true;
    if (dirs === null) return true;
    if (explicit.has(dir.toLowerCase())) return true;
    return dirCache.has(dir);
  });
  // Never auto-create cache entries for paths passed only because they disappeared.
  const filtered = targets.filter((dir) => samePath(dir, root) || state.tree.expanded.has(dir) || (dirs ?? []).some((d) => samePath(d, dir)));
  for (const dir of filtered) {
    const entries = await loadDir(dir);
    if (entries === null && !samePath(dir, root)) {
      state.tree.expanded.delete(dir);
      dirCache.delete(dir);
    }
  }
  pruneExpanded();
  renderTree();
  notify('tree');
}

/** Drops expanded paths that are no longer present in their parent's entries. */
function pruneExpanded() {
  const workspace = ws();
  if (!workspace) return;
  for (const dir of [...state.tree.expanded]) {
    if (!dirCache.has(dir) || dirCache.get(dir)?.error) {
      state.tree.expanded.delete(dir);
      continue;
    }
    const parent = dirname(dir);
    const entries = dirCache.get(parent)?.entries;
    if (entries && !entries.some((entry) => entry.isDir && samePath(entry.path, dir))) {
      state.tree.expanded.delete(dir);
    }
  }
}

// ---------------------------------------------------------------------------
// Selection, expansion, reveal
// ---------------------------------------------------------------------------

export function selectPath(path, { render = true } = {}) {
  state.tree.selectedPath = path ?? null;
  if (render) {
    renderTree();
    scrollSelectedIntoView();
  }
  notify('tree');
}

export function getSelectedPath() {
  return state.tree.selectedPath;
}

/** Returns { path, name, isDir } for the selected row, or null. */
export function getSelectedInfo() {
  const workspace = ws();
  const selected = state.tree.selectedPath;
  if (!workspace || !selected) return null;
  if (samePath(selected, workspace.root)) {
    return { path: workspace.root, name: workspace.name, isDir: true, root: true };
  }
  if (treeEl) {
    for (const row of treeEl.querySelectorAll('.tree-row:not(.tree-row--editing)')) {
      if (samePath(row.dataset.path, selected)) {
        return { path: row.dataset.path, name: row.dataset.name, isDir: row.dataset.dir === 'true' };
      }
    }
  }
  return { path: selected, name: basename(selected), isDir: Boolean(dirCache.get(selected)?.loaded) };
}

function scrollSelectedIntoView() {
  if (!treeEl) return;
  const selected = treeEl.querySelector('.tree-row.is-selected');
  if (selected) selected.scrollIntoView({ block: 'nearest' });
}

export async function toggleDir(path) {
  if (!path) return;
  if (state.tree.expanded.has(path)) {
    state.tree.expanded.delete(path);
    renderTree();
    bus.emit('tree:expanded-changed');
    return;
  }
  state.tree.expanded.add(path);
  renderTree();
  bus.emit('tree:expanded-changed');
  if (!dirCache.get(path)?.loaded) {
    await loadDir(path);
    renderTree();
  }
}

export function collapseAll() {
  state.tree.expanded.clear();
  renderTree();
  bus.emit('tree:expanded-changed');
}

function joinRelative(base, name) {
  return joinPath(base, name);
}

/** Expands every ancestor of `path`, selects it and scrolls it into view. */
export async function revealPath(path) {
  const workspace = ws();
  if (!workspace || !path) return;
  const root = workspace.root;
  if (!samePath(path, root) && !isPathInside(root, path)) return;
  if (samePath(path, root)) {
    selectPath(state.tree.selectedPath, { render: true });
    return;
  }
  const relative = relativeTo(root, path).split('/').filter(Boolean);
  let current = root;
  for (let index = 0; index < relative.length - 1; index += 1) {
    current = joinRelative(current, relative[index]);
    state.tree.expanded.add(current);
    if (!dirCache.get(current)?.loaded) await loadDir(current);
  }
  let candidate = joinRelative(current, relative[relative.length - 1]);
  const parentEntries = dirCache.get(current)?.entries ?? [];
  const entry = parentEntries.find((item) => samePath(item.path, candidate));
  if (entry) candidate = entry.path;
  const isDir = Boolean(entry?.isDir) || Boolean(dirCache.get(candidate)?.loaded);
  if (isDir) {
    state.tree.expanded.add(candidate);
    if (!dirCache.get(candidate)?.loaded) await loadDir(candidate);
  }
  state.tree.selectedPath = candidate;
  renderTree();
  scrollSelectedIntoView();
  notify('tree');
  bus.emit('tree:expanded-changed');
}

// ---------------------------------------------------------------------------
// Inline create / rename
// ---------------------------------------------------------------------------

export async function startCreate(parentPath, kind = 'file') {
  const workspace = ws();
  if (!workspace) {
    toast.info('Open a folder first to create files.');
    return;
  }
  let parent = parentPath || workspace.root;
  if (!treeEl) {
    // Explorer view is not mounted; ask the sidebar to show it first.
    bus.emit('explorer:ensure-visible');
    await new Promise((resolve) => setTimeout(resolve, 80));
  }
  if (!samePath(parent, workspace.root)) {
    state.tree.expanded.add(parent);
    if (!dirCache.get(parent)?.loaded) await loadDir(parent);
    bus.emit('tree:expanded-changed');
  }
  editing = { mode: kind === 'dir' ? 'create-dir' : 'create-file', parentPath: parent };
  if (treeEl) {
    renderTree();
    focusEditingInput();
  }
}

export function startRename(path) {
  const workspace = ws();
  if (!workspace || !path || samePath(path, workspace.root)) return;
  if (!treeEl) bus.emit('explorer:ensure-visible');
  editing = { mode: 'rename', path };
  if (treeEl) {
    renderTree();
    focusEditingInput();
  }
}

export function cancelEditing() {
  if (!editing) return;
  editing = null;
  renderTree();
}

function focusEditingInput() {
  if (!editing || !treeEl) return;
  requestAnimationFrame(() => {
    const input = treeEl?.querySelector('.tree-row__input');
    if (!input) return;
    input.focus();
    const value = input.value ?? '';
    if (editing?.mode === 'rename') {
      const dot = value.lastIndexOf('.');
      input.setSelectionRange(0, dot > 0 ? dot : value.length);
    } else {
      input.select();
    }
    input.scrollIntoView({ block: 'nearest' });
  });
}

async function commitEditing() {
  if (!editing || editing.committing) return;
  const current = editing;
  const input = current.inputEl ?? treeEl?.querySelector('.tree-row__input');
  const value = String(input?.value ?? '').trim();
  if (!value) {
    cancelEditing();
    return;
  }
  if (current.mode === 'rename' && state.workspace) {
    const existing = current.path ? basename(current.path) : '';
    if (value === existing) {
      cancelEditing();
      return;
    }
  }
  if (/[\\/]/.test(value) || value === '.' || value === '..') {
    toast.error('Names cannot contain slashes or be “.” or “..”.', { title: 'Invalid name' });
    cancelEditing();
    return;
  }
  current.committing = true;
  editing = null;
  try {
    const actions = await import('./file-actions.js');
    if (current.mode === 'create-file') {
      await actions.createFileEntry(current.parentPath, value);
    } else if (current.mode === 'create-dir') {
      await actions.createDirEntry(current.parentPath, value);
    } else if (current.mode === 'rename') {
      await actions.renameEntry(current.path, value);
    }
  } catch (error) {
    toast.error(errorMessage(error), { title: current.mode === 'rename' ? 'Rename failed' : 'Could not create entry' });
  }
  if (treeEl) renderTree();
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

function buildEditingRow(depth, { iconName, value = '', placeholder = 'Name' }) {
  const input = el('input', {
    type: 'text',
    class: 'tree-row__input',
    value,
    placeholder,
    spellcheck: 'false',
    autocomplete: 'off',
    'aria-label': placeholder,
  });
  if (editing) editing.inputEl = input;

  input.addEventListener('keydown', (event) => {
    event.stopPropagation();
    if (event.key === 'Enter') {
      event.preventDefault();
      commitEditing();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      cancelEditing();
    }
  });
  input.addEventListener('blur', () => {
    // Let an in-flight commit finish; otherwise commit on focus loss.
    if (editing && !editing.committing) commitEditing();
  });
  input.addEventListener('click', (event) => event.stopPropagation());
  input.addEventListener('dblclick', (event) => event.stopPropagation());
  input.addEventListener('contextmenu', (event) => event.stopPropagation());

  return el('div', {
    class: 'tree-row tree-row--editing',
    style: { paddingLeft: `${6 + depth * 14}px` },
  },
  el('span', { class: 'tree-row__chevron tree-row__chevron--leaf' }),
  el('span', { class: 'tree-row__icon' }, icon(iconName, { size: 'sm' })),
  input);
}

function buildRow(entry, depth) {
  const isDir = Boolean(entry.isDir);
  const expanded = isDir && state.tree.expanded.has(entry.path);
  const selected = state.tree.selectedPath && samePath(state.tree.selectedPath, entry.path);
  const clipboard = state.tree.clipboard;
  const cut = clipboard?.mode === 'cut' && samePath(clipboard.path, entry.path);
  const iconName = fileIcon(entry.name, { isDir, expanded });

  const row = el('div', {
    class: [
      'tree-row',
      isDir ? 'is-dir' : 'is-file',
      expanded ? 'is-expanded' : '',
      selected ? 'is-selected' : '',
      entry.hidden ? 'is-hidden-file' : '',
      entry.isSymlink ? 'is-symlink' : '',
      cut ? 'is-cut' : '',
    ].filter(Boolean).join(' '),
    role: 'treeitem',
    'aria-expanded': isDir ? String(expanded) : null,
    'aria-selected': String(Boolean(selected)),
    draggable: 'true',
    style: { paddingLeft: `${6 + depth * 14}px` },
    dataset: { path: entry.path, dir: String(isDir), name: entry.name, depth: String(depth) },
    title: entry.isSymlink ? `${entry.name} (symbolic link)` : entry.name,
  },
  el('span', { class: `tree-row__chevron${isDir ? '' : ' tree-row__chevron--leaf'}` },
    isDir ? icon('chevron_right', { size: 'sm' }) : null),
  el('span', { class: 'tree-row__icon' }, icon(iconName, { size: 'sm' })),
  el('span', { class: 'tree-row__name', text: entry.name }),
  );

  if (isDir && expanded && editing && editing.mode !== 'rename' && editing.parentPath && samePath(editing.parentPath, entry.path)) {
    // The inline editor for this folder is rendered after the row by the caller.
  }
  return row;
}

function appendEntries(container, dirPath, depth, isRoot = false) {
  const cache = dirCache.get(dirPath);

  // Inline "new file / new folder" editor directly under this directory.
  if (editing && editing.mode !== 'rename' && editing.parentPath && samePath(editing.parentPath, dirPath)) {
    const isDir = editing.mode === 'create-dir';
    container.appendChild(buildEditingRow(depth, {
      iconName: isDir ? 'folder' : 'draft',
      placeholder: isDir ? 'Folder name' : 'File name',
    }));
  }
  if (isRoot && editing && editing.mode !== 'rename' && editing.parentPath && samePath(editing.parentPath, dirPath)) {
    // Already rendered above (root case); nothing extra to do.
  }

  if (!cache || (!cache.loaded && cache.loading)) {
    container.appendChild(el('div', { class: 'tree-message' },
      el('span', { class: 'tree-spinner' }), ' Loading folder…'));
    return;
  }
  if (!cache || (cache.error && !cache.loaded)) {
    container.appendChild(el('div', { class: 'tree-message tree-message--error' },
      el('div', { text: `Could not read this folder: ${cache?.error ?? 'Unknown error'}` }),
      el('button', {
        type: 'button', class: 'btn btn--text btn--sm', style: { marginTop: '6px', paddingLeft: '0' },
        onClick: (event) => { event.stopPropagation(); loadDir(dirPath).then(() => renderTree()); },
      }, icon('refresh', { size: 'sm' }), 'Retry'),
    ));
    return;
  }
  if (cache.entries.length === 0) {
    if (!isRoot || !editing || editing.mode === 'rename' || !samePath(editing.parentPath ?? '', dirPath)) {
      container.appendChild(el('div', {
        class: 'tree-message',
        style: { paddingLeft: `${12 + depth * 14}px` },
        text: isRoot ? 'This folder is empty.' : 'Empty folder',
      }));
    }
    return;
  }
  for (const entry of cache.entries) {
    if (editing?.mode === 'rename' && editing.path && samePath(editing.path, entry.path)) {
      container.appendChild(buildEditingRow(depth, { iconName: fileIcon(entry.name, { isDir: entry.isDir }), value: entry.name, placeholder: 'New name' }));
      continue;
    }
    container.appendChild(buildRow(entry, depth));
    if (entry.isDir && state.tree.expanded.has(entry.path)) {
      appendEntries(container, entry.path, depth + 1, false);
    }
  }
}

export function renderTree() {
  if (!treeEl) return;
  const workspace = ws();
  const scrollTop = treeEl.scrollTop;
  const fragment = document.createDocumentFragment();

  if (!workspace) {
    fragment.appendChild(el('div', { class: 'tree-message', text: 'No folder is open.' }));
  } else {
    const rootCache = dirCache.get(workspace.root);
    if (!rootCache) {
      loadDir(workspace.root).then(() => renderTree());
    }
    if (rootCache?.loading && !rootCache.loaded) {
      fragment.appendChild(el('div', { class: 'tree-message' }, el('span', { class: 'tree-spinner' }), ' Loading workspace…'));
    } else {
      appendEntries(fragment, workspace.root, 0, true);
    }
  }
  replace(treeEl, fragment);
  treeEl.scrollTop = scrollTop;
  if (editing) focusEditingInput();
}

export function initTree(element) {
  treeEl = element;
  if (!treeEl) return;
  treeEl.addEventListener('click', onTreeClick);
  treeEl.addEventListener('dblclick', onTreeDblClick);
  treeEl.addEventListener('contextmenu', onTreeContextMenu);
  treeEl.addEventListener('keydown', onTreeKeyDown);
  treeEl.addEventListener('dragstart', onDragStart);
  treeEl.addEventListener('dragover', onDragOver);
  treeEl.addEventListener('dragleave', onDragLeave);
  treeEl.addEventListener('drop', onDrop);
  treeEl.addEventListener('dragend', cleanupDrag);
  renderTree();
}

// ---------------------------------------------------------------------------
// Pointer interaction
// ---------------------------------------------------------------------------

function rowInfo(row) {
  return {
    path: row.dataset.path,
    name: row.dataset.name,
    isDir: row.dataset.dir === 'true',
  };
}

function onTreeClick(event) {
  if (!treeEl || editing) return;
  if (event.target.closest('.tree-row--editing') || event.target.closest('button')) return;
  const row = event.target.closest('.tree-row');
  if (!row) return;
  const info = rowInfo(row);
  state.tree.selectedPath = info.path;
  if (info.isDir) {
    toggleDir(info.path);
  } else {
    renderTree();
    scrollSelectedIntoView();
    notify('tree');
    bus.emit('editor:open-file', { path: info.path, preview: true, focus: true });
  }
}

function onTreeDblClick(event) {
  if (editing) return;
  const row = event.target.closest('.tree-row');
  if (!row) return;
  const info = rowInfo(row);
  if (info.isDir) {
    // First click already toggled; keep double-click from collapsing twice.
    event.preventDefault();
  } else {
    bus.emit('editor:open-file', { path: info.path, preview: false, focus: true });
  }
}

function onTreeContextMenu(event) {
  if (!treeEl) return;
  const workspace = ws();
  if (!workspace) return;
  event.preventDefault();
  const row = event.target.closest('.tree-row');
  if (editing && row) return;
  if (row) {
    const info = rowInfo(row);
    state.tree.selectedPath = info.path;
    renderTree();
    notify('tree');
    bus.emit('tree:contextmenu', { ...info, x: event.clientX, y: event.clientY });
  } else {
    state.tree.selectedPath = workspace.root;
    renderTree();
    notify('tree');
    bus.emit('tree:contextmenu', { path: workspace.root, name: workspace.name, isDir: true, root: true, x: event.clientX, y: event.clientY });
  }
}

// ---------------------------------------------------------------------------
// Keyboard navigation
// ---------------------------------------------------------------------------

function visibleRows() {
  if (!treeEl) return [];
  return [...treeEl.querySelectorAll('.tree-row:not(.tree-row--editing)')];
}

function rowIndexFor(rows, path) {
  if (!path) return -1;
  return rows.findIndex((row) => samePath(row.dataset.path, path));
}

function selectRelative(delta) {
  const rows = visibleRows();
  if (rows.length === 0) return;
  const index = rowIndexFor(rows, state.tree.selectedPath);
  let next;
  if (index < 0) next = delta > 0 ? 0 : rows.length - 1;
  else next = Math.max(0, Math.min(rows.length - 1, index + delta));
  const info = rowInfo(rows[next]);
  state.tree.selectedPath = info.path;
  renderTree();
  scrollSelectedIntoView();
  notify('tree');
  treeEl?.focus();
}

async function openRow(row, { pin = false } = {}) {
  const info = rowInfo(row);
  if (info.isDir) {
    await toggleDir(info.path);
  } else {
    bus.emit('editor:open-file', { path: info.path, preview: !pin, focus: true });
  }
}

function onTreeKeyDown(event) {
  if (!treeEl || editing) return;
  if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return;
  const rows = visibleRows();
  const index = rowIndexFor(rows, state.tree.selectedPath);
  const current = index >= 0 ? rows[index] : null;
  const info = current ? rowInfo(current) : null;
  const workspace = ws();

  if (event.key === 'ArrowDown') {
    event.preventDefault();
    selectRelative(1);
  } else if (event.key === 'ArrowUp') {
    event.preventDefault();
    selectRelative(-1);
  } else if (event.key === 'Home') {
    event.preventDefault();
    if (rows.length) selectRelative(-rows.length - 1);
  } else if (event.key === 'End') {
    event.preventDefault();
    if (rows.length) selectRelative(rows.length + 1);
  } else if (event.key === 'ArrowRight') {
    event.preventDefault();
    if (info?.isDir) {
      if (!state.tree.expanded.has(info.path)) toggleDir(info.path);
      else selectRelative(1);
    }
  } else if (event.key === 'ArrowLeft') {
    event.preventDefault();
    if (!info) return;
    if (info.isDir && state.tree.expanded.has(info.path)) {
      toggleDir(info.path);
    } else {
      const parent = dirname(info.path);
      if (workspace && !samePath(parent, info.path)) {
        state.tree.selectedPath = parent;
        renderTree();
        scrollSelectedIntoView();
        notify('tree');
      }
    }
  } else if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault();
    if (current) openRow(current, { pin: true });
  } else if (event.key === 'F2') {
    if (info && !samePath(info.path, workspace?.root ?? '')) {
      event.preventDefault();
      startRename(info.path);
    }
  } else if (event.key === 'Delete') {
    if (info) {
      event.preventDefault();
      import('./file-actions.js').then((actions) => actions.deleteEntryInteractive(info.path)).catch(() => {});
    }
  } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'c') {
    if (info) {
      event.preventDefault();
      import('./file-actions.js').then((actions) => actions.clipboardCopy(info.path));
    }
  } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'x') {
    if (info) {
      event.preventDefault();
      import('./file-actions.js').then((actions) => actions.clipboardCut(info.path));
    }
  } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'v') {
    event.preventDefault();
    if (workspace) {
      const destDir = !info ? workspace.root : info.isDir ? info.path : dirname(info.path);
      import('./file-actions.js').then((actions) => actions.pasteInto(destDir)).catch(() => {});
    }
  }
}

// ---------------------------------------------------------------------------
// Drag & drop
// ---------------------------------------------------------------------------

function clearDropIndicators() {
  if (!treeEl) return;
  treeEl.classList.remove('is-root-drop');
  for (const row of treeEl.querySelectorAll('.is-drop-target')) row.classList.remove('is-drop-target');
}

function onDragStart(event) {
  if (editing) {
    event.preventDefault();
    return;
  }
  const row = event.target.closest?.('.tree-row');
  if (!row || !treeEl?.contains(row)) return;
  dragPath = row.dataset.path;
  event.dataTransfer.effectAllowed = 'copyMove';
  event.dataTransfer.setData('text/plain', dragPath);
  try { event.dataTransfer.setData('application/x-stratum-path', dragPath); } catch { /* ignore */ }
  row.classList.add('is-dragging');
}

function onDragOver(event) {
  if (!dragPath || !treeEl) return;
  const workspace = ws();
  if (!workspace) return;
  const row = event.target.closest?.('.tree-row');
  let target;
  if (row && treeEl.contains(row) && row.dataset.dir === 'true' && !row.classList.contains('tree-row--editing')) {
    target = row.dataset.path;
  } else if (!row) {
    // Blank space at the bottom of the tree drops into the workspace root.
    target = workspace.root;
  } else {
    return;
  }
  if (samePath(target, dragPath) || isPathInside(dragPath, target)) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = event.ctrlKey || event.altKey ? 'copy' : 'move';
  clearDropIndicators();
  dropTarget = target;
  if (row) row.classList.add('is-drop-target');
  else treeEl.classList.add('is-root-drop');
}

function onDragLeave(event) {
  if (!treeEl) return;
  if (event.relatedTarget && treeEl.contains(event.relatedTarget)) return;
  clearDropIndicators();
  dropTarget = null;
}

function cleanupDrag() {
  if (treeEl) {
    clearDropIndicators();
    for (const row of treeEl.querySelectorAll('.is-dragging')) row.classList.remove('is-dragging');
  }
  dragPath = null;
  dropTarget = null;
}

async function onDrop(event) {
  if (!dragPath) return;
  const workspace = ws();
  if (!workspace) return;
  let target = dropTarget;
  if (!target) {
    const row = event.target.closest?.('.tree-row');
    if (row && row.dataset.dir === 'true') target = row.dataset.path;
    else if (!row) target = workspace.root;
  }
  const source = dragPath;
  const copy = Boolean(event.ctrlKey || event.altKey);
  cleanupDrag();
  if (!target || samePath(target, source) || isPathInside(source, target)) return;
  event.preventDefault();
  try {
    const actions = await import('./file-actions.js');
    await actions.transferEntry(source, target, copy);
  } catch (error) {
    toast.error(errorMessage(error), { title: copy ? 'Copy failed' : 'Move failed' });
  }
}
