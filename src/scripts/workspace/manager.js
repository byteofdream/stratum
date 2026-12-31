/**
 * Workspace lifecycle: opening/closing folders, creating projects, restoring
 * and persisting `.stratum/workspace.json` and `.stratum/settings.json`,
 * tracking recent projects and building the Quick Open file index.
 */
import { state, setState, notify, resetWorkspaceState } from '../core/state.js';
import { bus } from '../core/events.js';
import { logger } from '../core/logger.js';
import { invoke, pickFolder } from '../core/tauri.js';
import {
  listRecentProjects, touchRecentProject, removeRecentProject, pinRecentProject,
} from '../core/storage.js';
import { basename, dirname, joinPath, samePath } from '../core/paths.js';
import { registerCommands } from '../core/commands.js';
import { el, icon, replace } from '../ui/dom.js';
import { openDialog, confirmDialog } from '../ui/dialogs.js';
import { notify as toast } from '../ui/notifications.js';
import { errorMessage, debounce, clamp } from '../ui/format.js';
import {
  updateConfig, normalizeWorkspaceSettings, DEFAULT_EXPLORER_EXCLUDES, DEFAULT_CONFIG,
} from './settings.js';
import {
  resetTabs, restoreTabs, serializeTabs, saveTab, saveTabAs, isRestoringTabs,
} from '../editor/tabs.js';
import { attachExplorerToWorkspace, refreshExplorer, resetExplorer } from '../explorer/explorer.js';
import { applyLayout, selectActivity } from '../panels/sidebar.js';
import { refreshGit, resetGit } from '../features/git.js';
import { resetTerminals } from '../terminal/terminal.js';
import { renderWelcome } from '../ui/welcome.js';

const ACTIVITIES = ['explorer', 'search', 'git', 'extensions'];
const BOTTOM_TABS = ['problems', 'output', 'terminal'];

let initialized = false;
let switching = false;
let suppressSave = false;

// ---------------------------------------------------------------------------
// Recents
// ---------------------------------------------------------------------------

export async function refreshRecents() {
  try {
    const list = await listRecentProjects();
    setState({ recentProjects: Array.isArray(list) ? list : [] });
  } catch (error) {
    logger.warn('Could not load recent projects', error);
  }
  return state.recentProjects;
}

export async function removeRecent(path) {
  try {
    await removeRecentProject(path);
    await refreshRecents();
    return true;
  } catch (error) {
    toast.error(errorMessage(error), { title: 'Could not remove recent project' });
    return false;
  }
}

export async function togglePinRecent(path, pinned) {
  try {
    await pinRecentProject(path, !pinned);
    await refreshRecents();
    return true;
  } catch (error) {
    toast.error(errorMessage(error), { title: 'Could not update recent project' });
    return false;
  }
}

// ---------------------------------------------------------------------------
// Layout normalization
// ---------------------------------------------------------------------------

function normalizeLayout(raw, config) {
  const base = {
    sidebarVisible: config?.ui?.sidebarVisible !== false,
    sidebarWidth: clamp(Number(config?.ui?.sidebarWidth) || 292, 220, 520),
    bottomVisible: false,
    bottomHeight: clamp(Number(config?.ui?.bottomHeight) || 268, 150, 900),
    bottomMaximized: false,
    bottomTab: 'terminal',
    activeActivity: ACTIVITIES.includes(config?.ui?.activeActivity) ? config.ui.activeActivity : 'explorer',
  };
  if (!raw || typeof raw !== 'object') return base;
  const layout = { ...base };
  if (typeof raw.sidebarVisible === 'boolean') layout.sidebarVisible = raw.sidebarVisible;
  if (Number.isFinite(Number(raw.sidebarWidth))) layout.sidebarWidth = clamp(Number(raw.sidebarWidth), 220, 520);
  if (typeof raw.bottomVisible === 'boolean') layout.bottomVisible = raw.bottomVisible;
  if (Number.isFinite(Number(raw.bottomHeight))) layout.bottomHeight = clamp(Number(raw.bottomHeight), 150, 900);
  if (typeof raw.bottomMaximized === 'boolean') layout.bottomMaximized = raw.bottomMaximized && layout.bottomVisible;
  if (BOTTOM_TABS.includes(raw.bottomTab)) layout.bottomTab = raw.bottomTab;
  if (ACTIVITIES.includes(raw.activeActivity)) layout.activeActivity = raw.activeActivity;
  return layout;
}

function notifyLayout() {
  notify('layout');
  bus.emit('layout:changed', { layout: state.layout });
}

// ---------------------------------------------------------------------------
// Workspace persistence
// ---------------------------------------------------------------------------

const scheduleSave = debounce(() => {
  saveWorkspaceState();
}, 420);

/** Writes tabs, active tab, expanded folders and layout to `.stratum/workspace.json`. */
export async function saveWorkspaceState({ force = false } = {}) {
  const workspace = state.workspace;
  if (!workspace || (suppressSave && !force) || isRestoringTabs()) return false;
  const payload = {
    ...serializeTabs(),
    expandedPaths: [...state.tree.expanded],
    layout: { ...state.layout },
  };
  try {
    await invoke('workspace_save', { root: workspace.root, name: 'workspace', value: payload });
    return true;
  } catch (error) {
    logger.warn('Could not save workspace metadata', error);
    return false;
  }
}

/** Deep-merges a patch into `.stratum/settings.json` and announces the change. */
export async function updateWorkspaceSettings(patch) {
  const workspace = state.workspace;
  if (!workspace) {
    toast.info('Open a workspace to change project settings.');
    return null;
  }
  const previous = workspace.settings;
  const merge = (target, source) => {
    const output = { ...target };
    for (const [key, value] of Object.entries(source ?? {})) {
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        output[key] = merge(typeof target?.[key] === 'object' && target[key] !== null ? target[key] : {}, value);
      } else if (value !== undefined) {
        output[key] = value;
      }
    }
    return output;
  };
  const next = normalizeWorkspaceSettings(merge(previous ?? {}, patch));
  workspace.settings = next;
  notify('workspace');
  try {
    await invoke('workspace_save', { root: workspace.root, name: 'settings', value: next });
  } catch (error) {
    workspace.settings = previous;
    notify('workspace');
    toast.error(errorMessage(error), { title: 'Could not save workspace settings' });
    return null;
  }
  bus.emit('workspace:settings-changed', { settings: next });
  return next;
}

// ---------------------------------------------------------------------------
// Quick Open file index
// ---------------------------------------------------------------------------

export async function refreshFileIndex() {
  const workspace = state.workspace;
  if (!workspace) {
    setState({ fileIndex: [] });
    return [];
  }
  try {
    const excludes = workspace.settings?.explorer?.excludes ?? DEFAULT_EXPLORER_EXCLUDES;
    const files = await invoke('list_workspace_files', {
      root: workspace.root,
      showHidden: false,
      excludes,
      limit: 8000,
    });
    if (state.workspace?.root === workspace.root) {
      setState({ fileIndex: Array.isArray(files) ? files : [] });
    }
    return state.fileIndex;
  } catch (error) {
    logger.warn('Could not build file index', error);
    return state.fileIndex;
  }
}

export async function ensureFileIndex() {
  if (!state.workspace) return [];
  if (state.fileIndex.length > 0) return state.fileIndex;
  return refreshFileIndex();
}

// ---------------------------------------------------------------------------
// Opening / closing
// ---------------------------------------------------------------------------

async function promptDirtyTabsForClose() {
  const dirty = state.tabs.filter((tab) => tab.dirty && tab.kind !== 'preview');
  if (dirty.length === 0) return true;
  const choice = await openDialog({
    title: dirty.length === 1 ? `Save changes to "${dirty[0].name}"?` : `Save changes to ${dirty.length} files?`,
    subtitle: 'Unsaved changes in the current workspace',
    iconName: 'save',
    size: 'sm',
    body: el('div', { class: 'dialog__message' },
      el('div', { text: 'These files have unsaved changes. Save them before closing the workspace?' }),
      el('ul', { style: { margin: '8px 0 0', paddingLeft: '18px', lineHeight: '1.7' } },
        ...dirty.slice(0, 10).map((tab) => el('li', { text: tab.name })),
        dirty.length > 10 ? el('li', { text: `…and ${dirty.length - 10} more` }) : null,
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
      const ok = tab.path ? await saveTab(tab.id, { silent: true }) : await saveTabAs(tab.id);
      if (!ok) return false;
    }
  }
  return true;
}

/**
 * Closes the current workspace. Prompts for unsaved files unless `skipPrompt`
 * is set. Returns false when the user cancels.
 */
export async function closeWorkspace({ skipPrompt = false } = {}) {
  const workspace = state.workspace;
  if (!workspace) return true;
  if (!skipPrompt) {
    const proceed = await promptDirtyTabsForClose();
    if (!proceed) return false;
  }
  scheduleSave.cancel();
  suppressSave = true;
  try {
    if (!skipPrompt) await saveWorkspaceState({ force: true });
    resetTabs();
    resetExplorer();
    resetGit();
    await resetTerminals();
    bus.emit('workspace:closing', { workspace });
    setState({ workspace: null });
    resetWorkspaceState();
    // Keep the shell layout consistent with the global defaults.
    const config = state.config ?? DEFAULT_CONFIG;
    state.layout = normalizeLayout(null, config);
    notifyLayout();
    applyLayout();
    selectActivity(state.layout.activeActivity, { force: true, focus: false });
    updateConfig((draft) => { draft.general.lastWorkspace = null; });
    renderWelcome();
    bus.emit('workspace:closed', { workspace });
    refreshRecents();
    bus.emit('output:log', { level: 'info', message: `Closed workspace ${workspace.name}`, source: 'Workspace' });
  } finally {
    suppressSave = false;
  }
  return true;
}

/**
 * Opens a folder as the active workspace. Closes any current workspace first
 * (prompting for unsaved files), then restores metadata, layout, folders and
 * tabs from `.stratum/`.
 */
export async function openWorkspace(path, { skipPrompt = false } = {}) {
  if (!path) return false;
  if (switching) return false;
  switching = true;
  suppressSave = true;
  try {
    if (state.workspace) {
      const closed = await closeWorkspace({ skipPrompt });
      if (!closed) return false;
    }

    let data;
    try {
      data = await invoke('workspace_open', { root: path });
    } catch (error) {
      toast.error(errorMessage(error), { title: 'Could not open folder' });
      return false;
    }

    const savedWorkspace = data.workspace && typeof data.workspace === 'object' ? data.workspace : {};
    const settings = normalizeWorkspaceSettings(data.settings ?? {});
    const layout = normalizeLayout(savedWorkspace.layout, state.config);

    state.workspace = {
      root: data.root,
      name: data.name || basename(data.root),
      workspace: savedWorkspace,
      settings,
      snippets: data.snippets ?? { version: 1, snippets: [] },
      warnings: Array.isArray(data.warnings) ? data.warnings : [],
    };
    state.layout = layout;
    notify('workspace');
    notifyLayout();
    applyLayout();

    await attachExplorerToWorkspace(Array.isArray(savedWorkspace.expandedPaths) ? savedWorkspace.expandedPaths : []);
    selectActivity(state.layout.activeActivity, { force: true, focus: false });

    try {
      await touchRecentProject(data.root, state.workspace.name);
    } catch (error) {
      logger.warn('Could not update recent projects', error);
    }
    await refreshRecents();
    updateConfig((draft) => { draft.general.lastWorkspace = data.root; });

    if (state.config?.general?.restoreTabs !== false) {
      await restoreTabs(savedWorkspace);
    } else {
      resetTabs();
    }

    for (const warning of state.workspace.warnings) {
      toast.warning(warning, { title: 'Workspace metadata recovered', duration: 7000 });
    }
    bus.emit('output:log', { level: 'success', message: `Opened workspace ${data.root}`, source: 'Workspace' });
    bus.emit('workspace:opened', { workspace: state.workspace });
    refreshGit();
    refreshFileIndex();
    bus.emit('editor:state-changed');
    return true;
  } finally {
    suppressSave = false;
    switching = false;
    if (state.workspace) scheduleSave();
  }
}

export async function openWorkspaceDialog() {
  const picked = await pickFolder({
    title: 'Open Folder as Workspace',
    defaultPath: state.config?.general?.lastWorkspace ?? undefined,
  }).catch((error) => {
    toast.error(errorMessage(error), { title: 'Folder picker failed' });
    return null;
  });
  if (!picked) return false;
  return openWorkspace(picked);
}

// ---------------------------------------------------------------------------
// Create project dialog
// ---------------------------------------------------------------------------

const TEMPLATES = [
  { id: 'empty', label: 'Empty project', description: 'Only a .stratum metadata folder. Start with a blank canvas.' },
  { id: 'web', label: 'Static web app', description: 'index.html, styles.css and app.js wired together — ready for the built-in HTML preview.' },
  { id: 'python', label: 'Python starter', description: 'main.py with a small entry point and README.' },
  { id: 'rust', label: 'Rust binary', description: 'Cargo.toml and src/main.rs for a native command-line program.' },
];

function validateProjectName(name) {
  const trimmed = String(name ?? '').trim();
  if (!trimmed) return 'Enter a project name.';
  if (trimmed.length > 80) return 'Project names must be 80 characters or fewer.';
  if (/[\\/:*?"<>|]/.test(trimmed)) return 'Project names cannot contain \\ / : * ? " < > |';
  if (trimmed === '.' || trimmed === '..') return 'Choose a different name.';
  if (/[\x00-\x1f]/.test(trimmed)) return 'Project names cannot contain control characters.';
  return null;
}

export function openCreateProjectDialog() {
  const nameInput = el('input', {
    type: 'text', class: 'field__input', placeholder: 'my-project', autocomplete: 'off', spellcheck: 'false', maxlength: '80',
  });
  const parentInput = el('input', {
    type: 'text', class: 'field__input', placeholder: 'Choose a parent folder…', autocomplete: 'off', spellcheck: 'false',
    value: state.config?.general?.lastWorkspace ? dirname(state.config.general.lastWorkspace) : '',
  });
  const browseButton = el('button', {
    type: 'button', class: 'btn btn--outlined btn--sm', style: { flex: 'none' },
  }, icon('folder_open', { size: 'sm' }), el('span', { text: 'Browse' }));
  browseButton.addEventListener('click', async () => {
    const picked = await pickFolder({
      title: 'Choose a parent folder for the new project',
      defaultPath: parentInput.value || undefined,
    }).catch(() => null);
    if (picked) parentInput.value = picked;
  });

  const templateSelect = el('select', { class: 'select', 'aria-label': 'Project template' },
    ...TEMPLATES.map((template) => el('option', { value: template.id, text: template.label })));
  const templateHint = el('div', { class: 'field__hint', text: TEMPLATES[0].description });
  templateSelect.addEventListener('change', () => {
    const selected = TEMPLATES.find((template) => template.id === templateSelect.value) ?? TEMPLATES[0];
    templateHint.textContent = selected.description;
  });

  const body = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '14px' } },
    el('div', { class: 'field' },
      el('label', { class: 'field__label', text: 'Project name' }),
      nameInput,
    ),
    el('div', { class: 'field' },
      el('label', { class: 'field__label', text: 'Location' }),
      el('div', { style: { display: 'flex', gap: '8px', alignItems: 'center' } }, parentInput, browseButton),
      el('div', { class: 'field__hint', text: 'A new folder with the project name is created inside this location.' }),
    ),
    el('div', { class: 'field' },
      el('label', { class: 'field__label', text: 'Template' }),
      el('div', { class: 'select-wrap' }, templateSelect, icon('expand_more', { size: 'sm' })),
      templateHint,
    ),
  );

  return openDialog({
    title: 'New Project',
    subtitle: 'Create a folder with optional starter files and a .stratum workspace.',
    iconName: 'create_new_folder',
    body,
    actions: [
      { label: 'Cancel', variant: 'text', value: null },
      {
        label: 'Create Project',
        variant: 'filled',
        icon: 'add',
        onClick: async () => {
          const name = nameInput.value.trim();
          const nameError = validateProjectName(name);
          if (nameError) throw new Error(nameError);
          const parentDir = parentInput.value.trim();
          if (!parentDir) throw new Error('Choose a parent folder for the project.');
          let result;
          try {
            result = await invoke('create_project', { parentDir, name, template: templateSelect.value || 'empty' });
          } catch (error) {
            throw new Error(errorMessage(error));
          }
          // Close the dialog first, then open the created workspace.
          setTimeout(() => { openWorkspace(result.root); }, 0);
          return 'created';
        },
      },
    ],
  });
}

// ---------------------------------------------------------------------------
// Startup restore
// ---------------------------------------------------------------------------

export async function restoreLastWorkspace() {
  const config = state.config;
  if (!config?.general?.reopenLastWorkspace) return false;
  const last = config.general.lastWorkspace;
  if (!last) return false;
  if (samePath(last, state.workspace?.root ?? '')) return true;
  const opened = await openWorkspace(last, { skipPrompt: true });
  if (!opened) {
    updateConfig((draft) => { draft.general.lastWorkspace = null; });
  }
  return opened;
}

// ---------------------------------------------------------------------------
// Init
// ---------------------------------------------------------------------------

export function initWorkspaceManager() {
  if (initialized) return;
  initialized = true;

  registerCommands([
    {
      id: 'workspace.openFolder',
      title: 'Open Folder…',
      category: 'Workspace',
      icon: 'folder_open',
      keybinding: 'Ctrl+O',
      handler: () => openWorkspaceDialog(),
    },
    {
      id: 'workspace.newProject',
      title: 'New Project…',
      category: 'Workspace',
      icon: 'create_new_folder',
      keybinding: 'Ctrl+Shift+O',
      handler: () => openCreateProjectDialog(),
    },
    {
      id: 'workspace.closeFolder',
      title: 'Close Folder',
      category: 'Workspace',
      icon: 'folder_off',
      keybinding: 'Ctrl+Shift+W',
      when: () => Boolean(state.workspace),
      handler: () => closeWorkspace(),
    },
    {
      id: 'workspace.refreshFiles',
      title: 'Refresh Explorer and File Index',
      category: 'Workspace',
      icon: 'refresh',
      when: () => Boolean(state.workspace),
      handler: async () => {
        await refreshExplorer();
        await refreshFileIndex();
        refreshGit();
      },
    },
    {
      id: 'workspace.revealActiveFile',
      title: 'Reveal Active File in Explorer',
      category: 'Workspace',
      icon: 'my_location',
      when: () => Boolean(state.workspace),
      handler: () => {
        const tab = state.tabs.find((item) => item.id === state.activeTabId);
        const target = tab?.path ?? tab?.sourcePath;
        if (target) bus.emit('explorer:reveal', { path: target });
      },
    },
  ]);

  bus.on('workspace:open-request', ({ path }) => {
    if (path) openWorkspace(path);
  });
  bus.on('workspace:close-request', () => { closeWorkspace(); });

  bus.on('tabs:changed', ({ reason } = {}) => {
    if (!state.workspace || suppressSave) return;
    if (reason === 'reset') return;
    scheduleSave();
  });
  bus.on('layout:changed', () => {
    if (state.workspace && !suppressSave) scheduleSave();
  });
  bus.on('tree:expanded-changed', () => {
    if (state.workspace && !suppressSave) scheduleSave();
  });
  bus.on('workspace:settings-changed', () => {
    if (!state.workspace) return;
    refreshFileIndex();
    refreshExplorer({ keepState: true });
  });
  bus.on('file:saved', () => { refreshFileIndex(); refreshGit(); });
  bus.on('files:changed', () => {
    if (!state.workspace) return;
    refreshGit();
    refreshFileIndex();
  });
  bus.on('config:changed', ({ config, initial }) => {
    if (initial) return;
    // Global layout defaults only apply when no workspace is open.
    if (!state.workspace && config?.ui) {
      state.layout.sidebarVisible = config.ui.sidebarVisible !== false;
      state.layout.sidebarWidth = clamp(Number(config.ui.sidebarWidth) || 292, 220, 520);
      state.layout.bottomHeight = clamp(Number(config.ui.bottomHeight) || 268, 150, 900);
      if (ACTIVITIES.includes(config.ui.activeActivity)) state.layout.activeActivity = config.ui.activeActivity;
      notifyLayout();
      applyLayout();
    }
  });
}

// Re-export helpers used by other modules.
export { joinPath, renderWelcome, confirmDialog };
