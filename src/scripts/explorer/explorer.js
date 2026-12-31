/**
 * Explorer sidebar view: workspace card, header actions, tree host, footer
 * with clipboard indicator and hidden-files toggle, plus explorer commands.
 */
import { state, watch } from '../core/state.js';
import { bus } from '../core/events.js';
import { registerCommands } from '../core/commands.js';
import { dirname } from '../core/paths.js';
import { el, icon, iconButton, replace } from '../ui/dom.js';
import { notify as toast } from '../ui/notifications.js';
import {
  refreshTreeDirs, initTree, renderTree, attachWorkspace, resetTree, revealPath,
  startCreate, startRename, collapseAll, getSelectedInfo, getRootEntries,
} from './tree.js';
import {
  deleteEntryInteractive, clipboardCopy, clipboardCut, pasteInto, openEntryContextMenu,
} from './file-actions.js';

let initialized = false;

function logOutput(level, message) {
  bus.emit('output:log', { level, message, source: 'Explorer' });
}

// ---------------------------------------------------------------------------
// Footer
// ---------------------------------------------------------------------------

function updateFooter() {
  const statusEl = document.getElementById('explorer-status');
  const actionsEl = document.getElementById('explorer-footer-actions');
  const workspace = state.workspace;
  if (!statusEl || !actionsEl) return;
  if (!workspace) {
    replace(statusEl);
    replace(actionsEl);
    return;
  }
  const clipboard = state.tree.clipboard;
  if (clipboard?.path) {
    replace(statusEl, el('span', { class: 'explorer__clipboard' },
      icon(clipboard.mode === 'cut' ? 'content_cut' : 'content_copy', { size: 'sm' }),
      el('span', { text: `${clipboard.mode === 'cut' ? 'Cut' : 'Copied'}: ${clipboard.name}` }),
    ));
    statusEl.title = `${clipboard.mode === 'cut' ? 'Cut' : 'Copied'}: ${clipboard.path}`;
  } else {
    const count = getRootEntries().length;
    replace(statusEl, String(count === 1 ? '1 item' : `${count} items`));
    statusEl.title = workspace.root;
  }
  const showHidden = Boolean(workspace.settings?.explorer?.showHidden);
  replace(actionsEl,
    iconButton(showHidden ? 'visibility' : 'visibility_off', {
      size: 'sm',
      label: showHidden ? 'Hide hidden files' : 'Show hidden files',
      tooltip: showHidden ? 'Hidden files are shown — click to hide' : 'Show hidden files',
      className: showHidden ? 'is-active' : '',
      onClick: () => toggleHidden(),
    }),
    iconButton('unfold_less', {
      size: 'sm',
      label: 'Collapse all folders',
      tooltip: 'Collapse all folders',
      onClick: () => collapseAll(),
    }),
  );
  statusEl.classList.toggle('explorer__clipboard', Boolean(clipboard?.path));
}

async function toggleHidden() {
  const workspace = state.workspace;
  if (!workspace) return;
  const next = !workspace.settings?.explorer?.showHidden;
  try {
    const { updateWorkspaceSettings } = await import('../workspace/manager.js');
    await updateWorkspaceSettings({ explorer: { showHidden: next } });
    logOutput('info', next ? 'Showing hidden files in the explorer.' : 'Hidden files are now hidden.');
  } catch (error) {
    toast.error(String(error?.message ?? error), { title: 'Could not update setting' });
  }
}

// ---------------------------------------------------------------------------
// View
// ---------------------------------------------------------------------------

function headerButton(iconName, label, tooltip, onClick, disabled = false) {
  return iconButton(iconName, { size: 'sm', label, tooltip, disabled, onClick });
}

export function mountExplorer(container) {
  const workspace = state.workspace;

  const header = el('div', { class: 'sidebar-header' },
    el('span', { class: 'sidebar-title', text: 'Explorer' }),
    el('div', { class: 'sidebar-header__actions' },
      headerButton('note_add', 'New file', 'New file', () => bus.emit('command:request', { id: 'explorer.newFile' }), !workspace),
      headerButton('create_new_folder', 'New folder', 'New folder', () => bus.emit('command:request', { id: 'explorer.newFolder' }), !workspace),
      headerButton('refresh', 'Refresh explorer', 'Refresh explorer', () => bus.emit('command:request', { id: 'explorer.refresh' }), !workspace),
      headerButton('unfold_less', 'Collapse folders', 'Collapse all folders', () => collapseAll(), !workspace),
    ),
  );

  if (!workspace) {
    const openFolder = el('button', {
      type: 'button', class: 'btn btn--filled btn--sm',
      onClick: () => bus.emit('command:request', { id: 'workspace.openFolder' }),
    }, icon('folder_open', { size: 'sm' }), 'Open Folder');
    const newProject = el('button', {
      type: 'button', class: 'btn btn--outlined btn--sm',
      onClick: () => bus.emit('command:request', { id: 'workspace.newProject' }),
    }, icon('create_new_folder', { size: 'sm' }), 'New Project');

    replace(container, el('div', { class: 'sidebar-view', dataset: { view: 'explorer' } },
      header,
      el('div', { class: 'sidebar-empty' },
        el('div', { class: 'sidebar-empty__icon' }, icon('folder_open', { size: 'lg' })),
        el('div', { class: 'sidebar-empty__title', text: 'No folder open' }),
        el('div', { class: 'sidebar-empty__text', text: 'Open an existing folder or create a new project to browse files, edit them and run a terminal inside it.' }),
        el('div', { class: 'sidebar-empty__actions' }, openFolder, newProject),
        el('div', { class: 'field__hint', style: { marginTop: '8px' }, text: 'Recent projects appear on the welcome screen.' }),
      ),
    ));
    return;
  }

  const tree = el('div', {
    class: 'explorer__tree',
    id: 'explorer-tree',
    role: 'tree',
    'aria-label': `Files in ${workspace.name}`,
    tabindex: '0',
  });
  const footer = el('div', { class: 'explorer__footer', id: 'explorer-footer' },
    el('span', { id: 'explorer-status' }),
    el('span', { id: 'explorer-footer-actions', style: { display: 'inline-flex', alignItems: 'center', gap: '1px' } }),
  );

  const card = el('div', { class: 'workspace-card' },
    el('div', { class: 'workspace-card__badge' }, icon('layers', { size: 'md' })),
    el('div', { class: 'workspace-card__text' },
      el('div', { class: 'workspace-card__name', text: workspace.name, title: workspace.name }),
      el('div', { class: 'workspace-card__path', text: workspace.root, title: workspace.root }),
    ),
    iconButton('more_horiz', {
      size: 'sm',
      label: 'Workspace actions',
      tooltip: 'Workspace actions',
      onClick: (event) => {
        const rect = event.currentTarget.getBoundingClientRect();
        openEntryContextMenu({ path: workspace.root, name: workspace.name, isDir: true, root: true }, rect.right - 200, rect.bottom + 4);
      },
    }),
  );

  const view = el('div', { class: 'sidebar-view', dataset: { view: 'explorer' } },
    header,
    card,
    el('div', { class: 'explorer' }, tree, footer),
  );
  replace(container, view);
  initTree(tree);
  updateFooter();
}

// ---------------------------------------------------------------------------
// Public lifecycle helpers (used by workspace/manager.js)
// ---------------------------------------------------------------------------

export async function attachExplorerToWorkspace(expandedPaths = []) {
  await attachWorkspace(expandedPaths);
  updateFooter();
}

export async function refreshExplorer({ keepState = true } = {}) {
  if (!state.workspace) {
    updateFooter();
    return;
  }
  await refreshTreeDirs(null, { keepExtra: keepState });
  updateFooter();
}

export function resetExplorer() {
  resetTree();
}

export function renderExplorerIfMounted() {
  if (document.getElementById('explorer-tree')) renderTree();
  updateFooter();
}

// ---------------------------------------------------------------------------
// Init
// ---------------------------------------------------------------------------

function selectedOrRoot() {
  const workspace = state.workspace;
  if (!workspace) return null;
  return getSelectedInfo() ?? { path: workspace.root, name: workspace.name, isDir: true, root: true };
}

function destinationDirForCreate() {
  const info = selectedOrRoot();
  if (!info) return null;
  if (info.isDir) return info.path;
  return dirname(info.path);
}

export function initExplorer() {
  if (initialized) return;
  initialized = true;

  registerCommands([
    {
      id: 'explorer.newFile',
      title: 'New File in Explorer',
      category: 'Explorer',
      icon: 'note_add',
      when: () => Boolean(state.workspace),
      handler: () => {
        const dest = destinationDirForCreate();
        if (dest) startCreate(dest, 'file');
      },
    },
    {
      id: 'explorer.newFolder',
      title: 'New Folder in Explorer',
      category: 'Explorer',
      icon: 'create_new_folder',
      when: () => Boolean(state.workspace),
      handler: () => {
        const dest = destinationDirForCreate();
        if (dest) startCreate(dest, 'dir');
      },
    },
    {
      id: 'explorer.rename',
      title: 'Rename Selected File or Folder',
      category: 'Explorer',
      icon: 'edit',
      when: () => Boolean(state.workspace && state.tree.selectedPath),
      handler: () => {
        const info = getSelectedInfo();
        if (!info || info.root) {
          toast.info('Select a file or folder in the Explorer to rename it.');
          return;
        }
        startRename(info.path);
      },
    },
    {
      id: 'explorer.delete',
      title: 'Move Selected Item to Trash',
      category: 'Explorer',
      icon: 'delete',
      when: () => Boolean(state.workspace && state.tree.selectedPath),
      handler: async () => {
        const info = getSelectedInfo();
        if (!info || info.root) {
          toast.info('Select a file or folder in the Explorer to move it to the Trash.');
          return;
        }
        await deleteEntryInteractive(info.path);
      },
    },
    {
      id: 'explorer.copy',
      title: 'Copy Selected Item',
      category: 'Explorer',
      icon: 'content_copy',
      when: () => Boolean(state.workspace && state.tree.selectedPath),
      handler: () => {
        const info = getSelectedInfo();
        if (info && !info.root) clipboardCopy(info.path);
        else toast.info('Select a file or folder in the Explorer to copy it.');
      },
    },
    {
      id: 'explorer.cut',
      title: 'Cut Selected Item',
      category: 'Explorer',
      icon: 'content_cut',
      when: () => Boolean(state.workspace && state.tree.selectedPath),
      handler: () => {
        const info = getSelectedInfo();
        if (info && !info.root) clipboardCut(info.path);
        else toast.info('Select a file or folder in the Explorer to cut it.');
      },
    },
    {
      id: 'explorer.paste',
      title: 'Paste into Selected Folder',
      category: 'Explorer',
      icon: 'content_paste',
      when: () => Boolean(state.workspace && state.tree.clipboard?.path),
      handler: async () => {
        const info = selectedOrRoot();
        if (!info) return;
        const dest = info.isDir ? info.path : dirname(info.path);
        await pasteInto(dest);
      },
    },
    {
      id: 'explorer.refresh',
      title: 'Refresh Explorer',
      category: 'Explorer',
      icon: 'refresh',
      when: () => Boolean(state.workspace),
      handler: () => refreshExplorer(),
    },
    {
      id: 'explorer.collapseAll',
      title: 'Collapse All Folders in Explorer',
      category: 'Explorer',
      icon: 'unfold_less',
      when: () => Boolean(state.workspace),
      handler: () => collapseAll(),
    },
    {
      id: 'explorer.toggleHidden',
      title: 'Toggle Hidden Files in Explorer',
      category: 'Explorer',
      icon: 'visibility',
      when: () => Boolean(state.workspace),
      handler: () => toggleHidden(),
    },
  ]);

  bus.on('tree:contextmenu', (info) => {
    openEntryContextMenu(info, info.x, info.y);
  });

  bus.on('explorer:reveal', async ({ path }) => {
    if (!state.workspace || !path) return;
    bus.emit('explorer:ensure-visible');
    await new Promise((resolve) => setTimeout(resolve, 90));
    await revealPath(path);
  });

  bus.on('workspace:settings-changed', () => {
    updateFooter();
  });

  watch('tree', () => updateFooter(), { immediate: true });
  watch('workspace', () => {
    if (!document.getElementById('explorer-tree')) updateFooter();
  });
}
