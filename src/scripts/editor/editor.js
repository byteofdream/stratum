/**
 * Monaco Editor lifecycle: lazy loading, theme generation from CSS tokens,
 * option updates and model attachment. Only one editor instance is created
 * and reused for every file tab; each tab keeps its own text model + view state.
 */
import { state, setState } from '../core/state.js';
import { bus } from '../core/events.js';
import { logger } from '../core/logger.js';
import { loadMonaco } from '../ui/component-loader.js';
import { withTheme, cssVar, toHexColor } from '../ui/theme-utils.js';
import { el, icon } from '../ui/dom.js';
import { setMonaco, getRecord, getRecordByUri, getAllRecords } from './models.js';

export const MONACO_THEME_IDS = {
  dark: 'stratum-dark',
  light: 'stratum-light',
  midnight: 'stratum-midnight',
};

let monaco = null;
let editor = null;
let loadPromise = null;
let currentTabId = null;
let themesDefined = false;
let cursorListener = null;

export function getMonaco() {
  return monaco;
}

export function getEditor() {
  return editor;
}

export function isEditorReady() {
  return Boolean(editor && monaco);
}

export function getAttachedTabId() {
  return currentTabId;
}

export function hasFocusedEditor() {
  if (!editor) return false;
  return Boolean(editor.hasTextFocus?.() || editor.hasWidgetFocus?.());
}

// ---------------------------------------------------------------------------
// Options + themes derived from config / CSS variables
// ---------------------------------------------------------------------------

export function editorOptionsFromConfig(config = state.config) {
  const e = config?.editor ?? {};
  const fontFamily = String(e.fontFamily || 'JetBrains Mono').trim() || 'JetBrains Mono';
  const familyStack = fontFamily === 'monospace'
    ? `'JetBrains Mono', 'Cascadia Code', Consolas, monospace`
    : `'${fontFamily.replace(/'/g, '')}', 'JetBrains Mono', Consolas, monospace`;
  return {
    automaticLayout: true,
    fontFamily: familyStack,
    fontSize: Number(e.fontSize) || 14,
    lineHeight: Number(e.lineHeight) || 22,
    fontLigatures: e.fontLigatures !== false,
    fontWeight: '400',
    letterSpacing: 0,
    minimap: { enabled: e.minimap !== false, renderCharacters: false, maxColumn: 100, scale: 1 },
    wordWrap: ['off', 'on', 'wordWrapColumn', 'bounded'].includes(e.wordWrap) ? e.wordWrap : 'off',
    wordWrapColumn: 100,
    smoothScrolling: e.smoothScrolling !== false,
    cursorSmoothCaretAnimation: e.cursorSmoothCaretAnimation ?? 'on',
    lineNumbers: e.lineNumbers ?? 'on',
    renderWhitespace: e.renderWhitespace ?? 'selection',
    bracketPairColorization: { enabled: e.bracketPairColorization !== false },
    padding: { top: Number(e.paddingTop) || 0, bottom: 14 },
    scrollBeyondLastLine: false,
    scrollbar: {
      verticalScrollbarSize: 10,
      horizontalScrollbarSize: 10,
      useShadows: false,
      verticalSliderSize: 6,
      horizontalSliderSize: 6,
      alwaysConsumeMouseWheel: false,
    },
    overviewRulerLanes: 0,
    hideCursorInOverviewRuler: true,
    overviewRulerBorder: false,
    stickyScroll: { enabled: false },
    guides: { bracketPairs: true, indentation: true, highlightActiveBracketPair: true },
    cursorBlinking: 'smooth',
    cursorWidth: 2,
    roundedSelection: true,
    renderLineHighlight: 'all',
    renderLineHighlightOnlyWhenFocus: true,
    fixedOverflowWidgets: true,
    quickSuggestions: { other: true, comments: false, strings: false },
    suggest: { showWords: true, preview: true },
    acceptSuggestionOnEnter: 'on',
    tabCompletion: 'on',
    parameterHints: { enabled: true },
    folding: true,
    foldingHighlight: true,
    showFoldingControls: 'mouseover',
    glyphMargin: false,
    lineDecorationsWidth: 10,
    lineNumbersMinChars: 3,
    contextmenu: true,
    links: true,
    colorDecorators: true,
    mouseWheelZoom: true,
    multiCursorModifier: 'alt',
    dragAndDrop: true,
    copyWithSyntaxHighlighting: false,
    occurrencesHighlight: 'singleFile',
    selectionHighlight: true,
    matchBrackets: 'always',
    renderControlCharacters: false,
    unicodeHighlight: { ambiguousCharacters: false, invisibleCharacters: true },
    scrollbarTech: undefined,
  };
}

export function applyModelOptions(record) {
  if (!record || !monaco) return;
  const e = state.config?.editor ?? {};
  const tabSize = Number(e.tabSize) || 4;
  record.model.updateOptions({
    tabSize,
    indentSize: tabSize,
    insertSpaces: e.insertSpaces !== false,
    detectIndentation: false,
    trimAutoWhitespace: true,
    bracketColorization: e.bracketPairColorization !== false,
  });
}

export function applyModelOptionsToAll() {
  for (const record of getAllRecords()) applyModelOptions(record);
}

function cssColor(style, name, fallback = '#000000') {
  return toHexColor(cssVar(style, name, fallback), fallback);
}

function rgbaToHex8(value, fallback = '#ffffff3d') {
  const trimmed = String(value ?? '').trim();
  if (/^#[0-9a-f]{8}$/i.test(trimmed)) return trimmed;
  if (/^#[0-9a-f]{6}$/i.test(trimmed)) return `${trimmed}ff`;
  const match = trimmed.match(/rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+))?\s*\)/i);
  if (!match) return fallback;
  const hex = (part) => Math.max(0, Math.min(255, Math.round(Number(part)))).toString(16).padStart(2, '0');
  const alpha = match[4] === undefined ? 1 : Math.max(0, Math.min(1, Number(match[4])));
  return `#${hex(match[1])}${hex(match[2])}${hex(match[3])}${hex(alpha * 255)}`;
}

function buildThemeData(themeId) {
  return withTheme(themeId, (style) => {
    const surface = cssColor(style, '--surface', '#191c23');
    const elevated = cssColor(style, '--surface-elevated', '#222630');
    const inset = cssColor(style, '--surface-inset', '#14171d');
    const text = cssColor(style, '--text', '#f0f1f7');
    const textMuted = cssColor(style, '--text-muted', '#737987');
    const textSecondary = cssColor(style, '--text-secondary', '#a6aab7');
    const primary = cssColor(style, '--primary', '#b8c4ff');
    const border = cssColor(style, '--border', '#303541');
    const borderStrong = cssColor(style, '--border-strong', '#3d4453');
    const selection = rgbaToHex8(cssVar(style, '--selection'), '#b8c4ff3d');
    const soft = rgbaToHex8(cssVar(style, '--primary-soft'), '#b8c4ff1f');
    const hover = cssColor(style, '--surface-hover', '#272c38');
    const active = cssColor(style, '--surface-active', '#2e3443');
    const danger = cssColor(style, '--danger', '#ffb4ab');
    const warning = cssColor(style, '--warning', '#f3c56c');
    const success = cssColor(style, '--success', '#8fd9ab');
    const info = cssColor(style, '--info', '#b8c4ff');

    return {
      base: themeId === 'light' ? 'vs' : 'vs-dark',
      inherit: true,
      rules: [
        { token: 'comment', foreground: cssColor(style, '--syntax-comment', '#6f7a8f'), fontStyle: 'italic' },
        { token: 'keyword', foreground: cssColor(style, '--syntax-keyword', '#c4b5fd') },
        { token: 'keyword.control', foreground: cssColor(style, '--syntax-keyword', '#c4b5fd') },
        { token: 'keyword.operator', foreground: cssColor(style, '--syntax-operator', '#c6ccdb') },
        { token: 'string', foreground: cssColor(style, '--syntax-string', '#a5d6a7') },
        { token: 'string.escape', foreground: cssColor(style, '--syntax-number', '#f5b97a') },
        { token: 'number', foreground: cssColor(style, '--syntax-number', '#f5b97a') },
        { token: 'number.hex', foreground: cssColor(style, '--syntax-number', '#f5b97a') },
        { token: 'constant', foreground: cssColor(style, '--syntax-number', '#f5b97a') },
        { token: 'regexp', foreground: cssColor(style, '--syntax-string', '#a5d6a7') },
        { token: 'type', foreground: cssColor(style, '--syntax-type', '#86d9e6') },
        { token: 'type.identifier', foreground: cssColor(style, '--syntax-type', '#86d9e6') },
        { token: 'identifier', foreground: cssColor(style, '--text', '#f0f1f7') },
        { token: 'variable', foreground: cssColor(style, '--syntax-variable', '#f0b8c8') },
        { token: 'variable.predefined', foreground: cssColor(style, '--syntax-type', '#86d9e6') },
        { token: 'function', foreground: cssColor(style, '--syntax-function', '#93c5fd') },
        { token: 'tag', foreground: cssColor(style, '--syntax-tag', '#f2a7a0') },
        { token: 'metatag', foreground: cssColor(style, '--syntax-comment', '#6f7a8f') },
        { token: 'attribute.name', foreground: cssColor(style, '--syntax-attribute', '#e7c77b') },
        { token: 'attribute.value', foreground: cssColor(style, '--syntax-string', '#a5d6a7') },
        { token: 'property', foreground: cssColor(style, '--syntax-property', '#a9c6ff') },
        { token: 'delimiter', foreground: cssColor(style, '--syntax-operator', '#c6ccdb') },
        { token: 'operator', foreground: cssColor(style, '--syntax-operator', '#c6ccdb') },
        { token: 'annotation', foreground: cssColor(style, '--syntax-attribute', '#e7c77b') },
        { token: 'key', foreground: cssColor(style, '--syntax-property', '#a9c6ff') },
        { token: 'string.key.json', foreground: cssColor(style, '--syntax-property', '#a9c6ff') },
        { token: 'string.value.json', foreground: cssColor(style, '--syntax-string', '#a5d6a7') },
        { token: 'keyword.json', foreground: cssColor(style, '--syntax-keyword', '#c4b5fd') },
      ],
      colors: {
        'editor.background': surface,
        'editor.foreground': text,
        'editorLineNumber.foreground': textMuted,
        'editorLineNumber.activeForeground': primary,
        'editorCursor.foreground': primary,
        'editor.selectionBackground': selection,
        'editor.inactiveSelectionBackground': soft,
        'editor.selectionHighlightBackground': soft,
        'editor.wordHighlightBackground': soft,
        'editor.wordHighlightStrongBackground': selection,
        'editor.findMatchBackground': selection,
        'editor.findMatchHighlightBackground': soft,
        'editor.lineHighlightBackground': elevated,
        'editor.lineHighlightBorder': '#00000000',
        'editorIndentGuide.background1': border,
        'editorIndentGuide.activeBackground1': borderStrong,
        'editorWhitespace.foreground': borderStrong,
        'editorRuler.foreground': border,
        'editorBracketMatch.background': soft,
        'editorBracketMatch.border': primary,
        'editorGutter.background': surface,
        'editorWidget.background': elevated,
        'editorWidget.foreground': text,
        'editorWidget.border': borderStrong,
        'editorSuggestWidget.background': elevated,
        'editorSuggestWidget.border': borderStrong,
        'editorSuggestWidget.foreground': text,
        'editorSuggestWidget.selectedBackground': active,
        'editorSuggestWidget.highlightForeground': primary,
        'editorSuggestWidget.focusHighlightForeground': primary,
        'editorHoverWidget.background': elevated,
        'editorHoverWidget.border': borderStrong,
        'editorHoverWidget.foreground': text,
        'editorGhostText.foreground': textMuted,
        'input.background': inset,
        'input.foreground': text,
        'input.border': border,
        'input.placeholderForeground': textMuted,
        'inputOption.activeBackground': soft,
        'inputOption.activeBorder': primary,
        'inputOption.activeForeground': text,
        'dropdown.background': elevated,
        'dropdown.foreground': text,
        'dropdown.border': borderStrong,
        'focusBorder': primary,
        'list.hoverBackground': hover,
        'list.hoverForeground': text,
        'list.focusBackground': soft,
        'list.focusForeground': text,
        'list.activeSelectionBackground': active,
        'list.activeSelectionForeground': text,
        'list.inactiveSelectionBackground': soft,
        'list.highlightForeground': primary,
        'list.errorForeground': danger,
        'list.warningForeground': warning,
        'scrollbar.shadow': '#00000000',
        'scrollbarSlider.background': rgbaToHex8(cssVar(style, '--scrollbar'), '#a0a8be38'),
        'scrollbarSlider.hoverBackground': rgbaToHex8(cssVar(style, '--scrollbar-hover'), '#a0a8be66'),
        'scrollbarSlider.activeBackground': rgbaToHex8(cssVar(style, '--scrollbar-hover'), '#a0a8be66'),
        'minimap.background': surface,
        'minimapSlider.background': soft,
        'minimapSlider.hoverBackground': soft,
        'editorError.foreground': danger,
        'editorWarning.foreground': warning,
        'editorInfo.foreground': info,
        'editorHint.foreground': success,
        'editorOverviewRuler.errorForeground': danger,
        'editorOverviewRuler.warningForeground': warning,
        'editorOverviewRuler.border': '#00000000',
        'peekView.border': borderStrong,
        'peekViewEditor.background': inset,
        'peekViewResult.background': elevated,
        'menu.background': elevated,
        'menu.foreground': text,
        'menu.selectionBackground': active,
        'menu.selectionForeground': text,
        'menu.border': borderStrong,
        'menu.separatorBackground': border,
      },
    };
  });
}

function defineAllThemes() {
  if (!monaco || themesDefined) return;
  const definitions = {};
  for (const themeId of Object.keys(MONACO_THEME_IDS)) {
    definitions[MONACO_THEME_IDS[themeId]] = buildThemeData(themeId);
  }
  for (const [id, data] of Object.entries(definitions)) {
    monaco.editor.defineTheme(id, data);
  }
  themesDefined = true;
  monaco.editor.setTheme(MONACO_THEME_IDS[state.config?.theme ?? 'dark'] ?? MONACO_THEME_IDS.dark);
}

/** Rebuilds every theme definition (e.g. after switching themes or styles reload). */
export function refreshThemeDefinitions() {
  if (!monaco) return;
  themesDefined = false;
  defineAllThemes();
}

export function applyEditorTheme(themeId = state.config?.theme ?? 'dark') {
  if (!monaco || !editor) return;
  if (!themesDefined) defineAllThemes();
  const id = MONACO_THEME_IDS[themeId] ?? MONACO_THEME_IDS.dark;
  monaco.editor.setTheme(id);
}

// ---------------------------------------------------------------------------
// Loading + instance lifecycle
// ---------------------------------------------------------------------------

function showLoading(host) {
  clearEditorMessage(host, '.editor-loading');
  host.appendChild(el('div', { class: 'editor-loading' },
    el('div', { class: 'editor-loading__spinner' }),
    el('div', { text: 'Loading the editor engine…' }),
  ));
}

function clearEditorMessage(host, selector) {
  for (const node of host.querySelectorAll(selector)) node.remove();
}

function showEditorError(host, error) {
  clearEditorMessage(host, '.editor-error');
  host.appendChild(el('div', { class: 'editor-error' },
    el('div', { class: 'editor-error__icon' }, icon('error', { size: 'lg' })),
    el('div', { class: 'editor-error__title', text: 'The editor could not be loaded' }),
    el('div', {
      class: 'editor-error__text',
      text: `Monaco Editor failed to start from the local vendor bundle: ${error?.message ?? String(error)}`,
    }),
    el('div', { class: 'editor-error__text', text: 'Try restarting STRATUM. If the problem persists, run the vendor sync script (npm run vendor) and rebuild the app.' }),
  ));
}

function bindEditorEvents() {
  cursorListener?.dispose();
  cursorListener = editor.onDidChangeCursorSelection((event) => {
    const model = editor.getModel();
    const position = event.selection.getPosition();
    let selection = 0;
    if (model && !event.selection.isEmpty()) {
      selection = model.getValueInRange(event.selection).length;
    }
    setState({
      cursor: {
        line: position.lineNumber,
        column: position.column,
        selection,
        selectedLines: event.selection.isEmpty()
          ? 0
          : event.selection.endLineNumber - event.selection.startLineNumber + 1,
      },
    });
  });
}

/**
 * Lazily loads Monaco and creates the single editor instance inside
 * `#monaco-host`. Safe to call repeatedly.
 */
export function ensureMonaco() {
  if (editor) return Promise.resolve({ monaco, editor });
  if (loadPromise) return loadPromise;
  loadPromise = (async () => {
    const host = document.getElementById('monaco-host');
    if (!host) throw new Error('Editor host element is missing.');
    showLoading(host);
    try {
      monaco = await loadMonaco();
      setMonaco(monaco);
      defineAllThemes();
      clearEditorMessage(host, '.editor-error');
      editor = monaco.editor.create(host, editorOptionsFromConfig());
      bindEditorEvents();
      bus.emit('monaco:ready', { monaco, editor });
      applyModelOptionsToAll();
      return { monaco, editor };
    } catch (error) {
      logger.error('Monaco failed to load', error);
      showEditorError(host, error);
      throw error;
    } finally {
      clearEditorMessage(host, '.editor-loading');
    }
  })().catch((error) => {
    loadPromise = null;
    throw error;
  });
  return loadPromise;
}

export function refreshEditorOptions() {
  if (!editor || !state.config) return;
  editor.updateOptions(editorOptionsFromConfig(state.config));
  applyModelOptionsToAll();
  applyEditorTheme(state.config.theme);
}

export function layoutEditor() {
  try {
    editor?.layout();
  } catch {
    // Layout can fail while the host is hidden; harmless.
  }
}

/** Shows a tab's model in the shared editor, preserving the previous tab's view state. */
export function attachModel(tabId) {
  if (!editor) return false;
  if (currentTabId && currentTabId !== tabId) {
    const previous = getRecord(currentTabId);
    if (previous && editor.getModel() === previous.model) {
      try {
        previous.viewState = editor.saveViewState();
      } catch {
        // Ignore stale view states.
      }
    }
  }
  const record = getRecord(tabId);
  if (!record) return false;
  applyModelOptions(record);
  if (editor.getModel() !== record.model) {
    editor.setModel(record.model);
  }
  currentTabId = tabId;
  if (record.viewState) {
    try {
      editor.restoreViewState(record.viewState);
    } catch {
      // A restored state may not apply to an edited buffer.
    }
  }
  layoutEditor();
  return true;
}

export function detachModel() {
  if (!editor) {
    currentTabId = null;
    return;
  }
  if (currentTabId) {
    const record = getRecord(currentTabId);
    if (record && editor.getModel() === record.model) {
      try {
        record.viewState = editor.saveViewState();
      } catch {
        // ignore
      }
    }
  }
  editor.setModel(null);
  currentTabId = null;
}

export function focusEditor() {
  try {
    editor?.focus();
  } catch {
    // Ignore focus errors while the host is hidden.
  }
}

/** Moves the caret to a 1-based position and optionally selects a range. */
export function revealPosition({ line = 1, column = 1, endLine = null, endColumn = null, selectLength = 0, focus = true } = {}) {
  if (!editor || !monaco) return;
  const model = editor.getModel();
  if (!model) return;
  const safeLine = Math.max(1, Math.min(model.getLineCount(), Number(line) || 1));
  const maxColumn = model.getLineMaxColumn(safeLine);
  const safeColumn = Math.max(1, Math.min(maxColumn, Number(column) || 1));
  const position = { lineNumber: safeLine, column: safeColumn };
  if (endLine && endColumn) {
    editor.setSelection({
      startLineNumber: safeLine,
      startColumn: safeColumn,
      endLineNumber: Math.max(1, Math.min(model.getLineCount(), Number(endLine))),
      endColumn: Number(endColumn),
    });
  } else if (selectLength > 0) {
    const end = model.getPositionAt(model.getOffsetAt(position) + selectLength);
    editor.setSelection({
      startLineNumber: safeLine,
      startColumn: safeColumn,
      endLineNumber: end.lineNumber,
      endColumn: end.column,
    });
  } else {
    editor.setPosition(position);
  }
  editor.revealPositionInCenterIfOutsideViewport(position, monaco.editor.ScrollType.Smooth);
  if (focus) focusEditor();
}

/**
 * Finds the record for a Monaco marker owner (URI string) without importing
 * the markers API here. Used by features/problems.js.
 */
export function resolveMarkerOwner(uriString) {
  return getRecordByUri(uriString);
}
