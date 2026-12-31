/**
 * File operations for the Explorer. Every mutation goes through Rust so path
 * confinement, symlink handling, trash deletion and `.stratum` protection are
 * enforced by the backend. This module keeps cached directories, tabs,
 * selection and the clipboard in sync afterwards.
 */
import { state, notify } from '../core/state.js';
import { bus } from '../core/events.js';
import { invoke } from '../core/tauri.js';
import { basename, dirname, samePath, relativeTo, isPathInside } from '../core/paths.js';
import { showContextMenu } from '../ui/context-menu.js';
import { confirmDialog } from '../ui/dialogs.js';
import { notify as toast } from '../ui/notifications.js';
import { errorMessage } from '../ui/format.js';
import {
  refreshTreeDirs, renderTree, selectPath, startCreate, startRename, getSelectedPath,
  toggleDir, collapseAll,
} from './tree.js';
import { handlePathsDeleted, handlePathsRenamed } from '../editor/tabs.js';

function root() {
  const workspace = state.workspace;
  if (!workspace) throw new Error('No workspace is open.');
  return workspace.root;
}

function logOutput(level, message) {
  bus.emit('output:log', { level, message, source: 'Explorer' });
}

async function afterMutation({ refresh = [], select = undefined, announce = null } = {}) {
  const dirs = new Set(refresh.filter(Boolean));
  if (root()) dirs.add(root());
  // Reload cached directories that might contain the affected entries.
  await refreshTreeDirs([...dirs]);
  if (select !== undefined) selectPath(select, { render: true });
  if (announce) logOutput('success', announce);
  bus.emit('files:changed', { dirs: [...dirs] });
}

// ---------------------------------------------------------------------------
// Create / rename
// ---------------------------------------------------------------------------

export async function createFileEntry(parentDir, name) {
  const r = root();
  const parent = parentDir || r;
  const entry = await invoke('create_file', { root: r, parent, name });
  await afterMutation({
    refresh: [parent, r],
    select: entry.path,
    announce: `Created file ${relativeTo(r, entry.path)}`,
  });
  return entry;
}

export async function createDirEntry(parentDir, name) {
  const r = root();
  const parent = parentDir || r;
  const entry = await invoke('create_dir', { root: r, parent, name });
  await afterMutation({
    refresh: [parent, r],
    select: entry.path,
    announce: `Created folder ${relativeTo(r, entry.path)}`,
  });
  return entry;
}

export async function renameEntry(path, newName) {
  const r = root();
  const oldPath = path;
  const newPath = await invoke('rename_path', { root: r, path: oldPath, newName });
  await handlePathsRenamed([{ oldPath, newPath }]);
  const selected = getSelectedPath();
  let nextSelection = newPath;
  if (selected && samePath(selected, oldPath)) nextSelection = newPath;
  else if (selected && isPathInside(oldPath, selected)) nextSelection = `${newPath}${selected.slice(oldPath.length)}`;
  else nextSelection = undefined;
  await afterMutation({
    refresh: [dirname(oldPath), dirname(newPath), r],
    select: nextSelection,
    announce: `Renamed ${relativeTo(r, oldPath)} → ${relativeTo(r, newPath)}`,
  });
  return newPath;
}

// ---------------------------------------------------------------------------
// Delete
// ---------------------------------------------------------------------------

export async function deleteEntry(path) {
  const r = root();
  await invoke('delete_path', { root: r, path });
  await handlePathsDeleted([path]);
  const selected = getSelectedPath();
  const fallback = samePath(selected ?? '', path) || isPathInside(path, selected ?? '') ? dirname(path) : undefined;
  await afterMutation({
    refresh: [dirname(path), r],
    select: fallback,
    announce: `Moved ${relativeTo(r, path)} to the system Trash`,
  });
}

export async function deleteEntryInteractive(path) {
  const r = root();
  try {
    if (state.config?.explorer?.confirmDelete !== false) {
      const confirmed = await confirmDialog({
        title: `Move “${basename(path)}” to Trash?`,
        message: samePath(path, r)
          ? 'The workspace folder itself cannot be deleted.'
          : 'The item will be moved to the system Trash. Open editors for this item will be closed.',
        details: elDetails(relativeTo(r, path)),
        confirmLabel: 'Move to Trash',
        cancelLabel: 'Cancel',
        iconName: 'delete',
      });
      if (!confirmed) return false;
    }
    await deleteEntry(path);
    toast.success(`Moved “${basename(path)}” to Trash.`, {
      duration: 3200,
      action: { label: 'Refresh', onClick: () => refreshTreeDirs([dirname(path)]) },
    });
    return true;
  } catch (error) {
    toast.error(errorMessage(error), { title: 'Delete failed' });
    return false;
  }
}

function elDetails(text) {
  const node = document.createElement('div');
  node.className = 'field__hint';
  node.style.marginTop = '8px';
  node.style.fontFamily = 'var(--font-mono)';
  node.style.overflowWrap = 'anywhere';
  node.textContent = text;
  return node;
}

// ---------------------------------------------------------------------------
// Clipboard + paste
// ---------------------------------------------------------------------------

export function hasClipboard() {
  return Boolean(state.tree.clipboard?.path);
}

export function clipboardCopy(path) {
  const r = root();
  if (!path || !isPathInside(r, path) || samePath(path, r)) {
    toast.info('Select a file or folder to copy.');
    return;
  }
  state.tree.clipboard = { mode: 'copy', path, name: basename(path), isDir: Boolean(state.tree.expanded.has(path) || false) };
  notify('tree');
  renderTree();
}

export function clipboardCut(path) {
  const r = root();
  if (!path || !isPathInside(r, path) || samePath(path, r)) {
    toast.info('Select a file or folder to cut.');
    return;
  }
  state.tree.clipboard = { mode: 'cut', path, name: basename(path), isDir: false };
  notify('tree');
  renderTree();
}

export function clearClipboard() {
  state.tree.clipboard = null;
  notify('tree');
  renderTree();
}

export async function copyEntry(source, destDir) {
  const r = root();
  const newPath = await invoke('copy_path', { root: r, source, destDir });
  await afterMutation({
    refresh: [destDir, dirname(source), r],
    select: newPath,
    announce: `Copied ${relativeTo(r, source)} → ${relativeTo(r, newPath)}`,
  });
  return newPath;
}

export async function moveEntry(source, destDir) {
  const r = root();
  const newPath = await invoke('move_path', { root: r, source, destDir });
  if (samePath(newPath, source)) return newPath;
  await handlePathsRenamed([{ oldPath: source, newPath }]);
  const selected = getSelectedPath();
  let nextSelection = newPath;
  if (selected && isPathInside(source, selected)) nextSelection = `${newPath}${selected.slice(source.length)}`;
  else if (!selected || !isPathInside(newPath, selected)) nextSelection = newPath;
  await afterMutation({
    refresh: [destDir, dirname(source), r],
    select: nextSelection,
    announce: `Moved ${relativeTo(r, source)} → ${relativeTo(r, newPath)}`,
  });
  return newPath;
}

export async function transferEntry(source, destDir, copy) {
  return copy ? copyEntry(source, destDir) : moveEntry(source, destDir);
}

export async function pasteInto(destDir) {
  const clipboard = state.tree.clipboard;
  if (!clipboard?.path) {
    toast.info('Nothing to paste. Copy or cut a file or folder first.');
    return false;
  }
  const r = root();
  const dest = destDir || r;
  try {
    if (clipboard.mode === 'cut') {
      if (samePath(dirname(clipboard.path), dest)) {
        toast.info('The item is already in that folder.');
        return false;
      }
      const newPath = await moveEntry(clipboard.path, dest);
      state.tree.clipboard = null;
      notify('tree');
      renderTree();
      return newPath;
    }
    return await copyEntry(clipboard.path, dest);
  } catch (error) {
    toast.error(errorMessage(error), { title: clipboard.mode === 'cut' ? 'Move failed' : 'Copy failed' });
    return false;
  }
}

// ---------------------------------------------------------------------------
// Context menus
// ---------------------------------------------------------------------------

function withFeedback(title, fn) {
  return async () => {
    try {
      await fn();
    } catch (error) {
      toast.error(errorMessage(error), { title });
    }
  };
}

async function copyToClipboard(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success('Copied to clipboard.', { duration: 1600 });
  } catch {
    toast.error('The clipboard is not available.');
  }
}

/** Context menu for a tree row (or the root when `info.root` is true). */
export function openEntryContextMenu(info, x, y) {
  const workspace = state.workspace;
  if (!workspace) return;
  const r = workspace.root;
  const clipboard = state.tree.clipboard;
  const destDir = info.isDir ? info.path : dirname(info.path);
  const isRoot = Boolean(info.root) || samePath(info.path, r);
  const isHtml = !info.isDir && /\.html?$/i.test(info.name ?? '');
  const items = [];

  if (!isRoot) {
    if (info.isDir) {
      items.push({ label: 'Open Folder', icon: 'folder_open', onClick: () => toggleDir(info.path) });
    } else {
      items.push({ label: 'Open', icon: 'open_in_new', onClick: () => bus.emit('editor:open-file', { path: info.path, preview: false, focus: true }) });
      items.push({ label: 'Open Preview Tab', icon: 'visibility', onClick: () => bus.emit('editor:open-file', { path: info.path, preview: true, focus: true }) });
      if (isHtml) {
        items.push({ label: 'Preview HTML in STRATUM', icon: 'preview', onClick: () => bus.emit('preview:open-html', { path: info.path }) });
      }
    }
    items.push({ type: 'separator' });
  }

  items.push({ label: 'New File…', icon: 'note_add', onClick: () => startCreate(destDir, 'file') });
  items.push({ label: 'New Folder…', icon: 'create_new_folder', onClick: () => startCreate(destDir, 'dir') });
  items.push({
    label: 'Paste',
    icon: 'content_paste',
    shortcut: 'Ctrl+V',
    disabled: !clipboard?.path,
    onClick: () => pasteInto(destDir),
  });

  if (!isRoot) {
    items.push({ type: 'separator' });
    items.push({ label: 'Copy', icon: 'content_copy', shortcut: 'Ctrl+C', onClick: () => clipboardCopy(info.path) });
    items.push({ label: 'Cut', icon: 'content_cut', shortcut: 'Ctrl+X', onClick: () => clipboardCut(info.path) });
    items.push({ type: 'separator' });
    items.push({ label: 'Copy Path', icon: 'link', onClick: () => copyToClipboard(info.path) });
    items.push({ label: 'Copy Relative Path', icon: 'link', onClick: () => copyToClipboard(relativeTo(r, info.path)) });
    items.push({ type: 'separator' });
    items.push({ label: 'Rename…', icon: 'edit', shortcut: 'F2', onClick: () => startRename(info.path) });
    items.push({
      label: 'Move to Trash',
      icon: 'delete',
      danger: true,
      shortcut: 'Del',
      onClick: () => { deleteEntryInteractive(info.path); },
    });
  } else {
    items.push({ type: 'separator' });
    items.push({ label: 'Refresh Explorer', icon: 'refresh', onClick: withFeedback('Refresh failed', () => refreshTreeDirs()) });
    items.push({ label: 'Collapse Folders', icon: 'unfold_less', onClick: () => collapseAll() });
    items.push({ label: 'Copy Folder Path', icon: 'link', onClick: () => copyToClipboard(r) });
    items.push({ type: 'separator' });
    items.push({ label: 'Settings', icon: 'tune', onClick: () => bus.emit('command:request', { id: 'app.openSettings' }) });
    items.push({ label: 'Close Folder', icon: 'folder_off', onClick: () => bus.emit('workspace:close-request') });
  }

  showContextMenu(items, { x, y, ariaLabel: isRoot ? 'Workspace actions' : `Actions for ${info.name}` });
}

