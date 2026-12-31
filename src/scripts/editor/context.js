/**
 * Editor-level context menu additions. Monaco already provides cut/copy/paste,
 * command palette and formatting entries; STRATUM adds workspace actions such
 * as copying paths and previewing HTML.
 */
import { bus } from '../core/events.js';
import { notify } from '../ui/notifications.js';
import { isEditorReady, getEditor } from './editor.js';
import { getActiveTab, openPreviewForPath } from './tabs.js';

let wired = false;

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    notify.success('Copied to clipboard.', { duration: 1600 });
  } catch {
    notify.error('The clipboard is not available.');
  }
}

export function initEditorContext() {
  if (wired) return;
  wired = true;

  const attach = () => {
    const editor = getEditor();
    if (!editor || !isEditorReady()) return;
    if (attach.done) return;
    attach.done = true;

    editor.addAction({
      id: 'stratum.copy-full-path',
      label: 'STRATUM: Copy Full Path',
      contextMenuGroupId: '9_stratum',
      contextMenuOrder: 1,
      precondition: 'resourceScheme == file',
      run: () => {
        const tab = getActiveTab();
        if (tab?.path) copyText(tab.path);
      },
    });

    editor.addAction({
      id: 'stratum.copy-relative-path',
      label: 'STRATUM: Copy Relative Path',
      contextMenuGroupId: '9_stratum',
      contextMenuOrder: 2,
      run: () => {
        const tab = getActiveTab();
        if (tab) copyText(tab.relative ?? tab.name);
      },
    });

    editor.addAction({
      id: 'stratum.preview-html',
      label: 'STRATUM: Preview HTML',
      contextMenuGroupId: '9_stratum',
      contextMenuOrder: 3,
      precondition: 'resourceExtname == .html || resourceExtname == .htm',
      run: () => {
        const tab = getActiveTab();
        if (tab?.path) openPreviewForPath(tab.path);
      },
    });

    editor.addAction({
      id: 'stratum.reveal-explorer',
      label: 'STRATUM: Reveal in Explorer',
      contextMenuGroupId: '9_stratum',
      contextMenuOrder: 4,
      precondition: 'resourceScheme == file',
      run: () => {
        const tab = getActiveTab();
        if (tab?.path) bus.emit('explorer:reveal', { path: tab.path });
      },
    });
  };

  bus.on('monaco:ready', () => queueMicrotask(attach));
  if (isEditorReady()) attach();
}
