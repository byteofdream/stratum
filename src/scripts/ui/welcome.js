/**
 * Welcome screen shown when no workspace folder is open. Every card and
 * recent-project row triggers a real action (open folder, create project,
 * command palette, reopen recent project, pin/remove recent entries).
 */
import { state, watch } from '../core/state.js';
import { bus } from '../core/events.js';
import { el, icon, replace, clear } from './dom.js';
import { showContextMenu } from './context-menu.js';
import { notify } from './notifications.js';
import { timeAgo } from './format.js';

let wired = false;

function requestCommand(id) {
  bus.emit('command:request', { id });
}

function kbd(...keys) {
  return el('span', { class: 'start-card__kbd' }, ...keys.flatMap((key, index) => [
    index > 0 ? el('span', { text: '+' }) : null,
    el('span', { class: 'kbd', text: key }),
  ]));
}

function shortcut(k1, k2, label) {
  return el('span', { class: 'welcome__shortcut' },
    el('span', { class: 'kbd', text: k1 }),
    k2 ? el('span', { class: 'kbd', text: k2 }) : null,
    el('span', { text: label }),
  );
}

function startCard({ iconName, title, description, keys = [], primary = false, onClick }) {
  return el('button', {
    type: 'button',
    class: `start-card${primary ? ' start-card--primary' : ''}`,
    onClick,
  },
  el('div', { class: 'start-card__top' },
    el('span', { class: 'start-card__icon' }, icon(iconName, { size: 'md' })),
    keys.length ? kbd(...keys) : null,
  ),
  el('div', { class: 'start-card__title', text: title }),
  el('div', { class: 'start-card__desc', text: description }),
  );
}

function renderHero() {
  return el('div', { class: 'welcome__hero' },
    el('img', { class: 'welcome__logo', src: './assets/images/logo.svg', alt: 'STRATUM logo', draggable: 'false' }),
    el('div', {},
      el('div', { class: 'welcome__eyebrow', text: 'A NEW LAYER OF DEVELOPMENT' }),
      el('div', { class: 'welcome__title', text: 'STRATUM' }),
      el('div', { class: 'welcome__tagline', text: 'A focused desktop workspace for reading, writing and running code. Open a folder to get started with the editor, terminal and project tools.' }),
    ),
  );
}

function renderStart() {
  return el('section', {},
    el('div', { class: 'welcome__section-heading' }, icon('rocket_launch', { size: 'sm' }), 'Start'),
    el('div', { class: 'start-grid' },
      startCard({
        iconName: 'folder_open', title: 'Open Folder', primary: true, keys: ['Ctrl', 'O'],
        description: 'Use an existing folder as your workspace. Tabs, layout and settings are restored from .stratum.',
        onClick: () => requestCommand('workspace.openFolder'),
      }),
      startCard({
        iconName: 'create_new_folder', title: 'New Project', keys: ['Ctrl', 'Shift', 'O'],
        description: 'Scaffold an empty folder or a starter for a static website, Python program or Rust binary.',
        onClick: () => requestCommand('workspace.newProject'),
      }),
      startCard({
        iconName: 'keyboard_command_key', title: 'Command Palette', keys: ['Ctrl', 'Shift', 'P'],
        description: 'Search every STRATUM command and keyboard shortcut from one place.',
        onClick: () => requestCommand('workbench.showCommands'),
      }),
    ),
  );
}

async function openRecent(entry) {
  if (!entry.exists) {
    const { confirmDialog } = await import('./dialogs.js');
    const { removeRecent } = await import('../workspace/manager.js');
    const remove = await confirmDialog({
      title: 'Folder not found',
      message: `“${entry.name}” no longer exists at ${entry.path}. Remove it from the recent projects list?`,
      confirmLabel: 'Remove from list',
      cancelLabel: 'Keep',
      iconName: 'folder_off',
    });
    if (remove) await removeRecent(entry.path);
    return;
  }
  bus.emit('workspace:open-request', { path: entry.path });
}

function recentItem(entry) {
  const item = el('div', {
    class: `recent-item${entry.exists ? '' : ' is-missing'}`,
    role: 'button',
    tabindex: '0',
    title: entry.path,
    'aria-label': `${entry.exists ? 'Open' : 'Missing'} recent project ${entry.name}`,
  },
  el('span', { class: 'recent-item__icon' }, icon(entry.exists ? 'folder_open' : 'folder_delete', { size: 'md' })),
  el('div', { class: 'recent-item__text' },
    el('div', { class: 'recent-item__name' },
      el('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis' }, text: entry.name }),
      entry.pinned ? icon('keep', { size: 'sm', filled: true, className: 'recent-item__pin', title: 'Pinned' }) : null,
      entry.exists ? null : el('span', { class: 'recent-item__missing', text: 'Missing' }),
    ),
    el('div', { class: 'recent-item__path', text: entry.path }),
  ),
  el('div', { class: 'recent-item__meta' },
    el('span', { class: 'recent-item__time', text: timeAgo(entry.lastOpenedAt) }),
    el('button', {
      type: 'button',
      class: 'icon-btn icon-btn--sm',
      'aria-label': entry.pinned ? `Unpin ${entry.name}` : `Pin ${entry.name}`,
      'data-tooltip': entry.pinned ? 'Unpin project' : 'Pin project',
      onClick: async (event) => {
        event.stopPropagation();
        const { togglePinRecent } = await import('../workspace/manager.js');
        await togglePinRecent(entry.path, entry.pinned);
      },
    }, icon('keep', { size: 'sm', filled: Boolean(entry.pinned) })),
  ),
  );

  item.addEventListener('click', (event) => {
    if (event.target.closest('button')) return;
    openRecent(entry);
  });
  item.addEventListener('keydown', (event) => {
    if (event.target !== item) return;
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      openRecent(entry);
    }
  });
  item.addEventListener('contextmenu', async (event) => {
    event.preventDefault();
    const { togglePinRecent, removeRecent } = await import('../workspace/manager.js');
    showContextMenu([
      { label: entry.exists ? 'Open Folder' : 'Folder Missing', icon: 'folder_open', disabled: !entry.exists, onClick: () => openRecent(entry) },
      { type: 'separator' },
      { label: entry.pinned ? 'Unpin from Top' : 'Pin to Top', icon: 'keep', checked: Boolean(entry.pinned), onClick: () => togglePinRecent(entry.path, entry.pinned) },
      {
        label: 'Copy Path', icon: 'content_copy',
        onClick: async () => {
          try {
            await navigator.clipboard.writeText(entry.path);
            notify.success('Path copied to clipboard.', { duration: 1600 });
          } catch {
            notify.error('The clipboard is not available.');
          }
        },
      },
      { type: 'separator' },
      { label: 'Remove from Recent', icon: 'delete', danger: true, onClick: () => removeRecent(entry.path) },
    ], { x: event.clientX, y: event.clientY, ariaLabel: `Actions for ${entry.name}` });
  });

  return item;
}

function renderRecent() {
  const recents = state.recentProjects ?? [];
  // Pinned projects first, then most recently opened (the backend sorts too).
  const sorted = [...recents].sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || (b.lastOpenedAt ?? 0) - (a.lastOpenedAt ?? 0));

  const panel = el('div', { class: 'recent-panel' },
    el('div', { class: 'recent-panel__header' },
      el('span', { class: 'recent-panel__title' }, icon('history', { size: 'sm' }), 'Recent projects'),
      el('span', { class: 'recent-panel__count', text: sorted.length ? `${sorted.length} ${sorted.length === 1 ? 'workspace' : 'workspaces'}` : 'Stored locally in SQLite' }),
    ),
  );
  if (sorted.length === 0) {
    panel.appendChild(el('div', { class: 'welcome__recent-empty' },
      icon('folder_off', { size: 'md' }),
      el('span', { text: 'No recent projects yet. Open a folder or create a project and it will appear here.' }),
    ));
  } else {
    panel.appendChild(el('div', { class: 'welcome__recent-grid' }, ...sorted.slice(0, 8).map(recentItem)));
  }
  return panel;
}

function renderShortcuts() {
  return el('div', { class: 'welcome__shortcuts' },
    shortcut('Ctrl', 'P', 'Quick Open'),
    shortcut('Ctrl', 'Shift', 'Commands'),
    shortcut('Ctrl', 'Shift', 'F', 'Search'),
    shortcut('Ctrl', '`', 'Terminal'),
    shortcut('Ctrl', 'B', 'Sidebar'),
    shortcut('Ctrl', ',', 'Settings'),
  );
}

/** Rebuilds the welcome screen contents from current recents. */
export function renderWelcome() {
  const root = document.getElementById('welcome-screen');
  if (!root) return;
  replace(root, el('div', { class: 'welcome__inner' },
    renderHero(),
    renderStart(),
    renderRecent(),
    renderShortcuts(),
  ));
}

export function initWelcome() {
  if (wired) return;
  wired = true;
  renderWelcome();
  watch('recentProjects', () => renderWelcome());
  bus.on('workspace:closed', () => renderWelcome());
}
