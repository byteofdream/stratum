/**
 * Global configuration, theme/zoom application and the Settings dialog.
 *
 * Global settings live in `config.json` under the OS app-data directory.
 * Workspace-specific settings (.stratum/settings.json) are edited here too,
 * but are persisted by workspace/manager.js.
 */
import { bus } from '../core/events.js';
import { state, getState, setState } from '../core/state.js';
import { logger } from '../core/logger.js';
import { loadAppConfig, saveAppConfig, loadAppInfo } from '../core/storage.js';
import { getAppWebview } from '../core/tauri.js';
import { el, icon, replace } from '../ui/dom.js';
import { openDialog, confirmDialog } from '../ui/dialogs.js';
import { notify } from '../ui/notifications.js';
import { errorMessage, debounce, clamp } from '../ui/format.js';

export const THEMES = [
  { id: 'dark', name: 'Dark', description: 'The signature STRATUM palette' },
  { id: 'light', name: 'Light', description: 'Cool whites with indigo accents' },
  { id: 'midnight', name: 'Midnight', description: 'Deep navy with cold highlights' },
];

export const DEFAULT_EXPLORER_EXCLUDES = [
  'node_modules', '.git', 'target', 'dist', 'build', '__pycache__',
  '.stratum', '.DS_Store', 'Thumbs.db', '.idea', '.vscode',
];

export const DEFAULT_CONFIG = {
  version: 1,
  theme: 'dark',
  interface: {
    scale: 1,
  },
  editor: {
    fontFamily: 'JetBrains Mono',
    fontSize: 14,
    lineHeight: 22,
    fontLigatures: true,
    minimap: true,
    wordWrap: 'off',
    smoothScrolling: true,
    cursorSmoothCaretAnimation: 'on',
    tabSize: 4,
    insertSpaces: true,
    lineNumbers: 'on',
    renderWhitespace: 'selection',
    bracketPairColorization: true,
    paddingTop: 10,
  },
  explorer: {
    confirmDelete: true,
    autoReveal: true,
  },
  general: {
    reopenLastWorkspace: true,
    lastWorkspace: null,
    restoreTabs: true,
  },
  terminal: {
    defaultShell: 'default',
  },
  ui: {
    sidebarVisible: true,
    sidebarWidth: 292,
    bottomHeight: 268,
    activeActivity: 'explorer',
  },
};

export const DEFAULT_WORKSPACE_SETTINGS = {
  version: 1,
  explorer: {
    showHidden: false,
    excludes: [...DEFAULT_EXPLORER_EXCLUDES],
  },
  search: {
    include: '',
    excludes: 'node_modules, .git, target, dist, build, __pycache__, .stratum',
  },
};

const isPlainObject = (value) =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

/**
 * Recursively fills missing keys from defaults and rejects values whose type
 * does not match the default. Unknown keys are preserved for forward
 * compatibility with newer STRATUM versions.
 */
function mergeDefaults(defaults, source) {
  if (!isPlainObject(defaults)) return clone(defaults);
  const result = clone(defaults);
  if (!isPlainObject(source)) return result;

  for (const [key, value] of Object.entries(source)) {
    if (!(key in defaults)) {
      if (value === null || ['string', 'number', 'boolean', 'object'].includes(typeof value)) {
        result[key] = clone(value);
      }
      continue;
    }
    const fallback = defaults[key];
    if (isPlainObject(fallback)) {
      if (isPlainObject(value)) result[key] = mergeDefaults(fallback, value);
    } else if (fallback === null) {
      if (value === null || typeof value === 'string') result[key] = value;
    } else if (Array.isArray(fallback)) {
      if (Array.isArray(value)) result[key] = clone(value);
    } else if (typeof fallback === typeof value) {
      result[key] = value;
    }
  }
  return result;
}

function oneOf(value, allowed, fallback) {
  return allowed.includes(value) ? value : fallback;
}

export function normalizeConfig(raw) {
  const config = mergeDefaults(DEFAULT_CONFIG, raw);
  config.version = 1;
  config.theme = oneOf(config.theme, ['dark', 'light', 'midnight'], 'dark');
  config.interface.scale = Math.round(clamp(Number(config.interface.scale) || 1, 0.8, 1.5) * 100) / 100;

  const editor = config.editor;
  editor.fontFamily = String(editor.fontFamily || 'JetBrains Mono').trim().slice(0, 80) || 'JetBrains Mono';
  editor.fontSize = Math.round(clamp(Number(editor.fontSize) || 14, 9, 32));
  editor.lineHeight = Math.round(clamp(Number(editor.lineHeight) || 22, 12, 64));
  editor.tabSize = Math.round(clamp(Number(editor.tabSize) || 4, 1, 8));
  editor.paddingTop = Math.round(clamp(Number(editor.paddingTop) || 0, 0, 40));
  editor.wordWrap = oneOf(editor.wordWrap, ['off', 'on', 'wordWrapColumn', 'bounded'], 'off');
  editor.lineNumbers = oneOf(editor.lineNumbers, ['on', 'off', 'relative', 'minimal'], 'on');
  editor.cursorSmoothCaretAnimation = oneOf(editor.cursorSmoothCaretAnimation, ['off', 'explicit', 'on'], 'on');
  editor.renderWhitespace = oneOf(editor.renderWhitespace, ['none', 'boundary', 'selection', 'trailing'], 'selection');

  config.ui.sidebarWidth = Math.round(clamp(Number(config.ui.sidebarWidth) || 292, 220, 520));
  config.ui.bottomHeight = Math.round(clamp(Number(config.ui.bottomHeight) || 268, 150, 900));
  config.ui.activeActivity = oneOf(config.ui.activeActivity, ['explorer', 'search', 'git', 'extensions'], 'explorer');
  if (config.general.lastWorkspace !== null && typeof config.general.lastWorkspace !== 'string') {
    config.general.lastWorkspace = null;
  }
  config.terminal.defaultShell = String(config.terminal.defaultShell || 'default').slice(0, 32);
  return config;
}

export function normalizeWorkspaceSettings(raw) {
  const settings = mergeDefaults(DEFAULT_WORKSPACE_SETTINGS, raw);
  settings.version = 1;
  settings.explorer.excludes = (Array.isArray(settings.explorer.excludes) ? settings.explorer.excludes : [])
    .map((item) => String(item).trim())
    .filter(Boolean);
  if (!settings.explorer.excludes.includes('.stratum')) settings.explorer.excludes.push('.stratum');
  settings.search.include = String(settings.search.include ?? '');
  settings.search.excludes = String(settings.search.excludes ?? '');
  return settings;
}

// ---------------------------------------------------------------------------
// Loading, applying and saving
// ---------------------------------------------------------------------------

export async function initConfig() {
  let raw = {};
  try {
    const result = await loadAppConfig();
    raw = result?.config ?? {};
    state.configWarning = result?.warning ?? null;
  } catch (error) {
    state.configWarning = `Could not read config.json: ${errorMessage(error)}`;
  }
  const config = normalizeConfig(raw);
  setState({ config });
  applyConfig();
  bus.emit('config:changed', { config, initial: true });

  try {
    const info = await loadAppInfo();
    setState({ appInfo: info });
    const versionNode = document.getElementById('titlebar-version');
    if (versionNode && info?.version) versionNode.textContent = info.version;
  } catch (error) {
    logger.warn('Could not read application info', error);
  }

  if (state.configWarning) {
    notify.warning(state.configWarning, { title: 'Configuration recovered', duration: 8000 });
  }
  return config;
}

const persistConfig = debounce(async () => {
  try {
    await saveAppConfig(state.config);
    dirty = false;
  } catch (error) {
    logger.error('Failed to save config.json', error);
    notify.error(`Could not save settings: ${errorMessage(error)}`);
  }
}, 350);

let dirty = false;

export async function flushConfigSave() {
  persistConfig.cancel();
  if (!dirty) return;
  try {
    await saveAppConfig(state.config);
    dirty = false;
  } catch (error) {
    logger.error('Failed to flush config.json', error);
  }
}

/** Applies theme, editor CSS variables and interface zoom without reload. */
export function applyConfig({ scale = true } = {}) {
  const { config } = state;
  if (!config) return;
  const root = document.documentElement;
  root.dataset.theme = config.theme;
  root.style.setProperty('--editor-font-size', `${config.editor.fontSize}px`);
  root.style.setProperty('--editor-line-height', `${config.editor.lineHeight}px`);
  if (scale) applyInterfaceScale(config.interface.scale);
}

let cssZoomApplied = false;
export async function applyInterfaceScale(scale) {
  const value = clamp(Number(scale) || 1, 0.8, 1.5);
  try {
    const webview = getAppWebview();
    if (webview?.setZoom) {
      await webview.setZoom(value);
      if (cssZoomApplied) {
        document.documentElement.style.zoom = '';
        cssZoomApplied = false;
      }
      return;
    }
  } catch (error) {
    logger.warn('Native webview zoom failed; falling back to CSS zoom', error);
  }
  document.documentElement.style.zoom = String(value);
  cssZoomApplied = true;
}

/**
 * Updates global config through a patch object or mutator callback.
 * Persistence is debounced and flushed on close.
 */
export function updateConfig(updater, { save = true } = {}) {
  const current = state.config ?? normalizeConfig({});
  const draft = clone(current);
  if (typeof updater === 'function') updater(draft);
  else Object.assign(draft, mergeDefaults(draft, updater));
  const next = normalizeConfig(draft);
  setState({ config: next });
  applyConfig();
  bus.emit('config:changed', { config: next, initial: false });
  if (save) {
    dirty = true;
    persistConfig();
  }
  return next;
}

export function currentConfig() {
  return getState().config ?? normalizeConfig({});
}

// ---------------------------------------------------------------------------
// Settings dialog
// ---------------------------------------------------------------------------

function makeThemeCards(onSelect) {
  const grid = el('div', { class: 'theme-grid' });
  for (const theme of THEMES) {
    const card = el('button', {
      type: 'button',
      class: `theme-card${state.config.theme === theme.id ? ' is-active' : ''}`,
      dataset: { themeChoice: theme.id },
      'aria-pressed': String(state.config.theme === theme.id),
      title: theme.description,
      onClick: () => {
        onSelect(theme.id);
        for (const other of grid.children) {
          const active = other.dataset.themeChoice === theme.id;
          other.classList.toggle('is-active', active);
          other.setAttribute('aria-pressed', String(active));
        }
      },
    },
    el('div', { class: 'theme-card__preview' },
      el('div', { class: 'theme-card__rail' }, el('span'), el('span'), el('span'), el('span')),
      el('div', { class: 'theme-card__main' },
        el('div', { class: 'theme-card__tab' }),
        el('div', { class: 'theme-card__line theme-card__line--short' }),
        el('div', { class: 'theme-card__line' }),
        el('div', { class: 'theme-card__line theme-card__line--mid' }),
        el('div', { class: 'theme-card__line' }),
      ),
    ),
    el('div', { class: 'theme-card__meta' },
      el('span', { class: 'theme-card__name', text: theme.name }),
      icon('check_circle', { size: 'sm', filled: true, className: 'theme-card__check' }),
    ));
    grid.appendChild(card);
  }
  return grid;
}

function makeSelect(options, value, onChange, ariaLabel) {
  const select = el('select', { class: 'select', 'aria-label': ariaLabel });
  for (const option of options) {
    select.appendChild(el('option', { value: option.value, text: option.label }));
  }
  select.value = String(value);
  select.addEventListener('change', () => onChange(select.value));
  return el('div', { class: 'select-wrap' }, select, icon('expand_more', { size: 'sm' }));
}

function settingsRow(label, description, control) {
  return el('div', { class: 'settings-row' },
    el('div', { class: 'settings-row__text' },
      el('span', { class: 'settings-row__label', text: label }),
      description ? el('span', { class: 'settings-row__desc', text: description }) : null,
    ),
    el('div', { class: 'settings-row__control' }, control),
  );
}

function settingsSwitch(checked, onChange, ariaLabel) {
  const input = el('input', { type: 'checkbox', checked, 'aria-label': ariaLabel });
  input.addEventListener('change', () => onChange(input.checked));
  return el('label', { class: 'switch' }, input, el('span', { class: 'switch__track' }));
}

function group(title, iconName, ...children) {
  return el('section', { class: 'settings-group' },
    el('div', { class: 'settings-group__title' }, icon(iconName, { size: 'sm' }), title),
    ...children,
  );
}

function numberInput(value, { min, max, step = 1, ariaLabel, onChange }) {
  const input = el('input', {
    type: 'number',
    class: 'field__input',
    value: String(value),
    min: String(min),
    max: String(max),
    step: String(step),
    'aria-label': ariaLabel,
  });
  input.addEventListener('change', () => {
    const parsed = Number(input.value);
    if (!Number.isFinite(parsed)) {
      input.value = String(value);
      return;
    }
    onChange(clamp(parsed, min, max));
  });
  return input;
}

function buildAppearancePane() {
  const scaleValue = Math.round(state.config.interface.scale * 100);
  const scaleLabel = el('span', { class: 'slider-row__value', text: `${scaleValue}%` });
  const slider = el('input', {
    type: 'range',
    class: 'slider',
    min: '80',
    max: '150',
    step: '5',
    value: String(scaleValue),
    'aria-label': 'Interface scale',
  });
  slider.addEventListener('input', () => {
    const percent = Number(slider.value);
    scaleLabel.textContent = `${percent}%`;
    updateConfig((draft) => { draft.interface.scale = percent / 100; });
  });

  return el('div', { class: 'settings-pane' },
    el('div', { class: 'settings-pane__heading', text: 'Appearance' }),
    group('Theme', 'palette',
      makeThemeCards((theme) => updateConfig({ theme })),
      el('div', { class: 'field__hint', text: 'Themes switch instantly without reloading the window. Editor and terminal colors follow automatically.' }),
    ),
    group('Interface', 'aspect_ratio',
      settingsRow(
        'Interface scale',
        'Scales the whole window using the native webview zoom.',
        el('div', { class: 'slider-row', style: { width: '200px' } }, slider, scaleLabel),
      ),
    ),
  );
}

function buildEditorPane() {
  const editor = () => state.config.editor;
  const wrap = el('div', { class: 'settings-pane' },
    el('div', { class: 'settings-pane__heading', text: 'Editor' }),
    group('Typography', 'text_fields',
      settingsRow(
        'Font family',
        'Used by the code editor and integrated terminal.',
        makeSelect([
          { value: 'JetBrains Mono', label: 'JetBrains Mono' },
          { value: 'Cascadia Code', label: 'Cascadia Code' },
          { value: 'Consolas', label: 'Consolas' },
          { value: 'DejaVu Sans Mono', label: 'DejaVu Sans Mono' },
          { value: 'monospace', label: 'System monospace' },
        ], editor().fontFamily, (value) => updateConfig((draft) => { draft.editor.fontFamily = value; }), 'Editor font family'),
      ),
      settingsRow(
        'Font size',
        'Pixels. Default: 14.',
        numberInput(editor().fontSize, {
          min: 9, max: 32, ariaLabel: 'Editor font size',
          onChange: (value) => updateConfig((draft) => { draft.editor.fontSize = value; }),
        }),
      ),
      settingsRow(
        'Line height',
        'Pixels. Default: 22.',
        numberInput(editor().lineHeight, {
          min: 12, max: 64, ariaLabel: 'Editor line height',
          onChange: (value) => updateConfig((draft) => { draft.editor.lineHeight = value; }),
        }),
      ),
      settingsRow('Font ligatures', 'Render programming ligatures when the font supports them.',
        settingsSwitch(editor().fontLigatures, (value) => updateConfig((draft) => { draft.editor.fontLigatures = value; }), 'Font ligatures')),
    ),
    group('Editing', 'code',
      settingsRow(
        'Tab size',
        'Number of spaces inserted for indentation.',
        makeSelect([2, 4, 8].map((value) => ({ value, label: `${value} spaces` })), editor().tabSize,
          (value) => updateConfig((draft) => { draft.editor.tabSize = Number(value); }), 'Tab size'),
      ),
      settingsRow('Insert spaces', 'Use spaces instead of tabs when pressing Tab.',
        settingsSwitch(editor().insertSpaces, (value) => updateConfig((draft) => { draft.editor.insertSpaces = value; }), 'Insert spaces')),
      settingsRow(
        'Word wrap',
        'Wrap long lines inside the viewport.',
        makeSelect([
          { value: 'off', label: 'Off' },
          { value: 'on', label: 'On' },
          { value: 'wordWrapColumn', label: 'At column' },
          { value: 'bounded', label: 'Bounded' },
        ], editor().wordWrap, (value) => updateConfig((draft) => { draft.editor.wordWrap = value; }), 'Word wrap'),
      ),
      settingsRow(
        'Line numbers',
        'How line numbers are displayed.',
        makeSelect([
          { value: 'on', label: 'On' },
          { value: 'off', label: 'Off' },
          { value: 'relative', label: 'Relative' },
          { value: 'minimal', label: 'Minimal' },
        ], editor().lineNumbers, (value) => updateConfig((draft) => { draft.editor.lineNumbers = value; }), 'Line numbers'),
      ),
    ),
    group('View', 'visibility',
      settingsRow('Minimap', 'Show a compact overview of the document on the right.',
        settingsSwitch(editor().minimap, (value) => updateConfig((draft) => { draft.editor.minimap = value; }), 'Minimap')),
      settingsRow('Smooth scrolling', 'Animate scrolling inside the editor.',
        settingsSwitch(editor().smoothScrolling, (value) => updateConfig((draft) => { draft.editor.smoothScrolling = value; }), 'Smooth scrolling')),
      settingsRow('Bracket pair colorization', 'Colorize matching brackets by nesting level.',
        settingsSwitch(editor().bracketPairColorization, (value) => updateConfig((draft) => { draft.editor.bracketPairColorization = value; }), 'Bracket pair colorization')),
    ),
  );
  return wrap;
}

function buildWorkspacePane() {
  const workspace = state.workspace;
  const general = state.config.general;
  const platform = state.appInfo?.platform ?? 'windows';
  const shells = platform === 'windows'
    ? [{ value: 'default', label: 'System default' }, { value: 'powershell', label: 'PowerShell' }, { value: 'cmd', label: 'Command Prompt' }]
    : [{ value: 'default', label: 'System default' }, { value: 'bash', label: 'Bash' }, { value: 'zsh', label: 'Zsh' }];

  const pane = el('div', { class: 'settings-pane' },
    el('div', { class: 'settings-pane__heading', text: 'Workspace & Terminal' }),
    group('Startup', 'rocket_launch',
      settingsRow('Reopen last workspace', 'Open your most recent project when STRATUM starts.',
        settingsSwitch(general.reopenLastWorkspace, (value) => updateConfig((draft) => { draft.general.reopenLastWorkspace = value; }), 'Reopen last workspace')),
      settingsRow('Restore open tabs', 'Bring back tabs, active file and expanded folders for each project.',
        settingsSwitch(general.restoreTabs, (value) => updateConfig((draft) => { draft.general.restoreTabs = value; }), 'Restore open tabs')),
      settingsRow('Confirm before delete', 'Ask before moving files or folders to the system trash.',
        settingsSwitch(state.config.explorer.confirmDelete, (value) => updateConfig((draft) => { draft.explorer.confirmDelete = value; }), 'Confirm before delete')),
    ),
    group('Terminal', 'terminal',
      settingsRow('Default shell', 'Used when a new terminal tab is created.',
        makeSelect(shells, state.config.terminal.defaultShell, (value) => updateConfig((draft) => { draft.terminal.defaultShell = value; }), 'Default shell')),
    ),
  );

  if (!workspace) {
    pane.appendChild(el('div', { class: 'dialog__notice' },
      icon('info', { size: 'sm' }),
      el('span', { text: 'Open a workspace to edit its project-specific settings. Workspace metadata is stored in .stratum/settings.json inside the project.' }),
    ));
    return pane;
  }

  const settings = workspace.settings ?? normalizeWorkspaceSettings({});
  const excludesInput = el('input', {
    type: 'text',
    class: 'field__input',
    value: (settings.explorer.excludes ?? []).join(', '),
    'aria-label': 'Explorer excluded folders and files',
  });
  excludesInput.addEventListener('change', async () => {
    const excludes = excludesInput.value.split(',').map((item) => item.trim()).filter(Boolean);
    const { updateWorkspaceSettings } = await import('./manager.js');
    await updateWorkspaceSettings({ explorer: { excludes } });
    excludesInput.value = (state.workspace?.settings?.explorer?.excludes ?? []).join(', ');
  });

  const searchExcludes = el('input', {
    type: 'text',
    class: 'field__input',
    value: settings.search?.excludes ?? '',
    'aria-label': 'Search excluded folders and files',
  });
  searchExcludes.addEventListener('change', async () => {
    const { updateWorkspaceSettings } = await import('./manager.js');
    await updateWorkspaceSettings({ search: { excludes: searchExcludes.value } });
  });

  const hiddenInput = el('input', { type: 'checkbox', checked: Boolean(settings.explorer.showHidden), 'aria-label': 'Show hidden files' });
  hiddenInput.addEventListener('change', async () => {
    const { updateWorkspaceSettings } = await import('./manager.js');
    await updateWorkspaceSettings({ explorer: { showHidden: hiddenInput.checked } });
  });

  pane.appendChild(group('This workspace', 'folder_managed',
    el('div', { class: 'dialog__notice' },
      icon('folder_open', { size: 'sm' }),
      el('span', {}, 'Editing ', el('strong', { text: `${workspace.name}/.stratum/settings.json` }), '. Changes are saved automatically.'),
    ),
    settingsRow('Show hidden files', 'Display dotfiles and hidden OS entries in the explorer.',
      el('label', { class: 'switch' }, hiddenInput, el('span', { class: 'switch__track' }))),
    el('div', { class: 'field' },
      el('label', { class: 'field__label', text: 'Explorer excludes' }),
      excludesInput,
      el('div', { class: 'field__hint', text: 'Comma-separated file and folder names hidden from the explorer tree. .stratum is always excluded.' }),
    ),
    el('div', { class: 'field' },
      el('label', { class: 'field__label', text: 'Search excludes' }),
      searchExcludes,
      el('div', { class: 'field__hint', text: 'Comma-separated folder names or glob patterns skipped by global search and replace.' }),
    ),
  ));
  return pane;
}

function buildAboutPane(api) {
  const info = state.appInfo ?? {};
  const resetButton = el('button', { type: 'button', class: 'btn btn--outlined btn--sm' },
    icon('restart_alt', { size: 'sm' }), 'Reset all settings');
  resetButton.addEventListener('click', async () => {
    const confirmed = await confirmDialog({
      title: 'Reset all settings?',
      message: 'Theme, editor, interface and terminal preferences will return to their defaults. Workspace files and recent projects are not affected.',
      confirmLabel: 'Reset settings',
      iconName: 'restart_alt',
    });
    if (!confirmed) return;
    updateConfig(() => clone(DEFAULT_CONFIG));
    notify.success('Settings were reset to defaults.');
    api.close('reset');
  });

  return el('div', { class: 'settings-pane' },
    el('div', { class: 'about-hero' },
      el('img', { class: 'about-hero__logo', src: './assets/images/logo.svg', alt: '' }),
      el('div', {},
        el('div', { class: 'about-hero__name', text: 'STRATUM' }),
        el('div', { class: 'about-hero__tagline', text: 'A new layer of development.' }),
      ),
    ),
    group('Build', 'info',
      el('dl', { class: 'about-list' },
        el('dt', { text: 'Version' }), el('dd', { text: info.version ?? '0.4.0' }),
        el('dt', { text: 'Platform' }), el('dd', { text: `${info.platform ?? 'unknown'} · ${info.arch ?? ''}` }),
        el('dt', { text: 'Frontend' }), el('dd', { text: 'Vanilla JavaScript · Monaco Editor · xterm.js' }),
        el('dt', { text: 'Backend' }), el('dd', { text: 'Rust · Tauri 2 · SQLite · portable-pty' }),
        el('dt', { text: 'Data folder' }), el('dd', { class: 'mono', text: info.configDir ?? 'Unavailable' }),
      ),
    ),
    group('Capabilities in 0.4', 'verified',
      el('div', { class: 'feature-card__text', text: 'Syntax highlighting and built-in JSON, TypeScript/JavaScript, CSS and HTML diagnostics come from Monaco language services. Full LSP integration, formatters, Git stage/commit workflows and the extension runtime are planned for v0.5–0.6.' }),
      el('ul', {},
        el('li', {}, icon('check_circle', { size: 'sm' }), el('span', { text: 'Workspace manager, explorer operations and crash-safe JSON metadata' })),
        el('li', {}, icon('check_circle', { size: 'sm' }), el('span', { text: 'Monaco editor with tabs, preview tabs, session restore and settings' })),
        el('li', {}, icon('check_circle', { size: 'sm' }), el('span', { text: 'Real PTY terminal, global search & replace, HTML preview, command palette' })),
        el('li', {}, icon('check_circle', { size: 'sm' }), el('span', { text: 'Read-only Git status, Problems and Output panels' })),
      ),
    ),
    el('div', { class: 'dialog__footer--split', style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px' } },
      el('span', { class: 'field__hint', text: 'Settings are stored in config.json and applied immediately.' }),
      resetButton,
    ),
  );
}

/**
 * Opens the Settings sheet. All controls apply immediately and are persisted
 * through the debounced config writer (flushed when the dialog closes).
 */
export function openSettingsDialog(initialTab = 'appearance') {
  let navButtons = [];
  let panes = {};
  const tabs = [
    { id: 'appearance', label: 'Appearance', icon: 'palette' },
    { id: 'editor', label: 'Editor', icon: 'code' },
    { id: 'workspace', label: 'Workspace', icon: 'folder_managed' },
    { id: 'about', label: 'About', icon: 'info' },
  ];

  return openDialog({
    title: 'Settings',
    subtitle: 'Personalize STRATUM. Changes are applied instantly.',
    iconName: 'tune',
    size: 'settings',
    flush: true,
    body: (api) => {
      panes = {
        appearance: buildAppearancePane(),
        editor: buildEditorPane(),
        workspace: buildWorkspacePane(),
        about: buildAboutPane(api),
      };

      const nav = el('nav', { class: 'settings__nav', 'aria-label': 'Settings sections' });
      navButtons = tabs.map((tab) => {
        const button = el('button', {
          type: 'button',
          class: `settings__nav-item${tab.id === initialTab ? ' is-active' : ''}`,
          dataset: { settingsTab: tab.id },
          onClick: () => select(tab.id),
        }, icon(tab.icon, { size: 'md' }), el('span', { text: tab.label }));
        nav.appendChild(button);
        return button;
      });

      const content = el('div', { class: 'settings__content' });
      const layout = el('div', { class: 'settings' }, nav, content);

      function select(id) {
        for (const button of navButtons) {
          button.classList.toggle('is-active', button.dataset.settingsTab === id);
        }
        replace(content, panes[id] ?? panes.appearance);
        content.scrollTop = 0;
      }
      select(tabs.some((tab) => tab.id === initialTab) ? initialTab : 'appearance');
      return layout;
    },
    actions: [
      { label: 'Done', variant: 'filled', value: 'done', autofocus: false },
    ],
  }).finally(async () => {
    await flushConfigSave();
  });
}
