/**
 * Bridges global config changes and monaco theme switches to the live editor.
 * Listens for `config:changed` and `theme:changed` (CSS-only theme switching)
 * and refreshes Monaco themes, options and text model indentation settings.
 */
import { bus } from '../core/events.js';
import { state } from '../core/state.js';
import {
  isEditorReady,
  refreshEditorOptions,
  refreshThemeDefinitions,
  applyEditorTheme,
} from './editor.js';

let initialized = false;

export function initEditorSettings() {
  if (initialized) return;
  initialized = true;

  bus.on('config:changed', ({ config }) => {
    if (!isEditorReady()) return;
    refreshEditorOptions();
    if (config?.theme) applyEditorTheme(config.theme);
  });

  bus.on('theme:changed', ({ theme }) => {
    if (!isEditorReady()) return;
    // Theme palettes are generated from CSS variables, so rebuild once the
    // new theme attribute has been applied and restyle the live editor.
    refreshThemeDefinitions();
    applyEditorTheme(theme ?? state.config?.theme ?? 'dark');
  });

  bus.on('monaco:ready', () => {
    refreshEditorOptions();
    applyEditorTheme(state.config?.theme ?? 'dark');
  });
}
