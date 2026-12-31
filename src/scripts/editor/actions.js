/**
 * File/editor commands exposed to shortcuts, the command palette and menus.
 */
import { state } from '../core/state.js';
import { bus } from '../core/events.js';
import { registerCommands } from '../core/commands.js';
import { notify } from '../ui/notifications.js';
import {
  getActiveTab, newUntitledFile, saveActiveTab, saveTabAs, saveAllTabs, closeActiveTab,
  closeAllTabs, closeSavedTabs, reopenClosedTab, openPreviewForPath,
} from './tabs.js';

let initialized = false;

export function initEditorActions() {
  if (initialized) return;
  initialized = true;

  registerCommands([
    {
      id: 'file.new',
      title: 'New File',
      category: 'File',
      icon: 'note_add',
      keybinding: 'Ctrl+N',
      when: () => Boolean(state.workspace),
      handler: () => newUntitledFile(),
    },
    {
      id: 'file.save',
      title: 'Save File',
      category: 'File',
      icon: 'save',
      keybinding: 'Ctrl+S',
      when: () => {
        const tab = getActiveTab();
        return Boolean(tab && tab.kind !== 'preview');
      },
      handler: () => saveActiveTab(),
    },
    {
      id: 'file.saveAs',
      title: 'Save File As…',
      category: 'File',
      icon: 'save_as',
      keybinding: 'Ctrl+Shift+S',
      when: () => {
        const tab = getActiveTab();
        return Boolean(tab && tab.kind !== 'preview');
      },
      handler: () => {
        const tab = getActiveTab();
        return tab ? saveTabAs(tab.id) : false;
      },
    },
    {
      id: 'file.saveAll',
      title: 'Save All Files',
      category: 'File',
      icon: 'save',
      when: () => state.tabs.some((tab) => tab.dirty),
      handler: () => saveAllTabs(),
    },
    {
      id: 'file.close',
      title: 'Close Editor',
      category: 'File',
      icon: 'close',
      keybinding: 'Ctrl+W',
      when: () => state.tabs.length > 0,
      handler: () => closeActiveTab(),
    },
    {
      id: 'file.closeAll',
      title: 'Close All Editors',
      category: 'File',
      icon: 'tab_close',
      when: () => state.tabs.length > 0,
      handler: () => closeAllTabs(),
    },
    {
      id: 'file.closeSaved',
      title: 'Close Saved Editors',
      category: 'File',
      icon: 'done_all',
      when: () => state.tabs.some((tab) => !tab.dirty),
      handler: () => closeSavedTabs(),
    },
    {
      id: 'file.reopenClosed',
      title: 'Reopen Closed Editor',
      category: 'File',
      icon: 'undo',
      keybinding: 'Ctrl+Shift+T',
      when: () => state.closedTabs.length > 0,
      handler: () => reopenClosedTab(),
    },
    {
      id: 'preview.openActive',
      title: 'Preview Active HTML File',
      category: 'Preview',
      icon: 'visibility',
      when: () => {
        const tab = getActiveTab();
        return Boolean(tab && tab.kind === 'file' && /\.html?$/i.test(tab.name));
      },
      handler: async () => {
        const tab = getActiveTab();
        if (!tab || tab.kind !== 'file' || !/\.html?$/i.test(tab.name)) {
          notify.info('Open an .html or .htm file to preview it.');
          return false;
        }
        return openPreviewForPath(tab.path);
      },
    },
    {
      id: 'edit.find',
      title: 'Find in Files',
      category: 'Search',
      icon: 'search',
      keybinding: 'Ctrl+F',
      handler: () => {
        bus.emit('search:focus', { replace: false });
      },
    },
    {
      id: 'edit.replace',
      title: 'Replace in Files',
      category: 'Search',
      icon: 'find_replace',
      keybinding: 'Ctrl+H',
      handler: () => {
        bus.emit('search:focus', { replace: true });
      },
    },
  ]);
}
