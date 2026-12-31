/** Activity rail, sidebar views, bottom panel and splitters. */
import { state, watch } from '../core/state.js';
import { bus } from '../core/events.js';
import { el, icon, replace } from '../ui/dom.js';
import { mountExplorer } from '../explorer/explorer.js';
import { invoke } from '../core/tauri.js';
import { notify } from '../ui/notifications.js';
import { mountExtensions } from '../features/extensions.js';

const activities = [['explorer', 'folder_open', 'Explorer'], ['search', 'search', 'Search'], ['git', 'account_tree', 'Source Control'], ['extensions', 'extension', 'Extensions']];
let ready = false;

function searchView(host) {
  const input = el('input', { class: 'field__input', placeholder: 'Search in workspace…' });
  const replaceInput = el('input', { class: 'field__input', placeholder: 'Replace with…', hidden: true });
  const results = el('div', { class: 'sidebar-body' });
  const run = el('button', { type: 'button', class: 'btn btn--filled btn--sm', text: 'Search', onClick: async () => {
    if (!state.workspace || !input.value) return;
    try {
      if (!replaceInput.hidden) { const result = await invoke('replace_in_files', { root: state.workspace.root, query: input.value, replacement: replaceInput.value, options: {} }); notify.success("Replaced " + result.replacements + " occurrence(s) in " + result.filesChanged + " file(s)."); bus.emit('files:changed'); return; }
      const data = await invoke('search_project', { root: state.workspace.root, query: input.value, options: {} });
      replace(results, ...(data.matches ?? []).slice(0, 100).map((match) => el('button', { type: 'button', class: 'search-result', onClick: () => bus.emit('editor:open-file', { path: match.path, preview: false }) },
        el('div', { text: match.relative ?? match.path }),
        el('div', { class: 'search-result__line', text: `${match.line}: ${match.lineText ?? ''}` }))));
      if (!data.matches?.length) replace(results, el('div', { class: 'panel-empty__text', text: 'No matches found.' }));
    } catch (error) { notify.error(String(error), { title: 'Search failed' }); }
  } });
  const toggleReplace = el('button', { type: 'button', class: 'btn btn--text btn--sm', text: 'Replace', onClick: () => { replaceInput.hidden = !replaceInput.hidden; toggleReplace.textContent = replaceInput.hidden ? 'Replace' : 'Find'; run.textContent = replaceInput.hidden ? 'Search' : 'Replace All'; } });
  replace(host, el('div', { class: 'sidebar-view' }, el('div', { class: 'sidebar-header' }, el('span', { class: 'sidebar-title', text: 'Search' })), el('div', { class: 'sidebar-body' }, input, replaceInput, el('div', { style: { display: 'flex', gap: '6px', marginTop: '8px' } }, run, toggleReplace), results))); 
}
function gitView(host) {
  replace(host, el('div', { class: 'sidebar-view' },
    el('div', { class: 'sidebar-header' }, el('span', { class: 'sidebar-title', text: 'Source Control' }), el('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Refresh', onClick: () => bus.emit('git:refresh') }, icon('refresh'))),
    el('div', { class: 'sidebar-body', id: 'git-view-body', text: state.workspace ? 'Loading repository status…' : 'Open a workspace to inspect Git status.' })));
  bus.emit('git:refresh');
}
function extensionsView(host) { mountExtensions(host); }
function renderActivity() {
  const host = document.getElementById('sidebar-views');
  if (!host) return;
  for (const button of document.querySelectorAll('.activity-btn[data-activity]')) button.classList.toggle('is-active', button.dataset.activity === state.layout.activeActivity);
  if (!state.layout.sidebarVisible) return;
  const id = activities.some(([key]) => key === state.layout.activeActivity) ? state.layout.activeActivity : 'explorer';
  if (id === 'explorer') mountExplorer(host); else if (id === 'search') searchView(host); else if (id === 'git') gitView(host); else extensionsView(host);
}
export function selectActivity(id, { force = false, focus = true } = {}) {
  if (!activities.some(([key]) => key === id)) return;
  if (!force && state.layout.activeActivity === id && state.layout.sidebarVisible) { toggleSidebar(); return; }
  state.layout.activeActivity = id; state.layout.sidebarVisible = true; applyLayout(); renderActivity();
  if (focus) document.getElementById('sidebar-views')?.focus?.();
}
export function toggleSidebar() { state.layout.sidebarVisible = !state.layout.sidebarVisible; applyLayout(); renderActivity(); bus.emit('layout:changed', { layout: state.layout }); }
export function applyLayout() {
  const sidebar = document.getElementById('sidebar');
  if (sidebar) { sidebar.hidden = !state.layout.sidebarVisible; sidebar.style.width = `${state.layout.sidebarWidth}px`; }
  const panel = document.getElementById('bottom-panel'); const split = document.getElementById('bottom-resizer');
  if (panel) { panel.hidden = !state.layout.bottomVisible; panel.style.height = `${state.layout.bottomHeight}px`; }
  if (split) split.hidden = !state.layout.bottomVisible;
  for (const id of ['problems', 'output', 'terminal']) { const view = document.getElementById(`panel-${id}`); if (view) view.hidden = id !== state.layout.bottomTab; }
  renderBottomTabs();
}
function renderBottomTabs() {
  const host = document.getElementById('bottom-tabs'); if (!host) return;
  replace(host, ...[['problems', 'Problems'], ['output', 'Output'], ['terminal', 'Terminal']].map(([id, label]) => el('button', { type: 'button', class: `panel-tab${state.layout.bottomTab === id ? ' is-active' : ''}`, role: 'tab', 'aria-selected': String(state.layout.bottomTab === id), onClick: () => showBottomTab(id) }, label)));
}
export function showBottomTab(id) {
  state.layout.bottomTab = id; state.layout.bottomVisible = true; applyLayout();
  if (id === 'terminal') bus.emit('terminal:ensure');
  bus.emit('layout:changed', { layout: state.layout });
}
export function initSidebar() {
  if (ready) return; ready = true;
  const primary = document.getElementById('activity-primary'); const secondary = document.getElementById('activity-secondary');
  if (primary) replace(primary, ...activities.map(([id, glyph, label]) => el('button', { type: 'button', class: 'activity-btn', 'data-activity': id, 'aria-label': label, 'data-tooltip': label, onClick: () => selectActivity(id) }, icon(glyph))));
  if (secondary) replace(secondary, el('button', { type: 'button', class: 'activity-btn', 'aria-label': 'Settings', 'data-tooltip': 'Settings', onClick: () => bus.emit('command:request', { id: 'app.openSettings' }) }, icon('settings')));
  document.getElementById('sidebar-resizer')?.addEventListener('pointerdown', (event) => {
    const start = event.clientX; const width = state.layout.sidebarWidth;
    const move = (next) => { state.layout.sidebarWidth = Math.max(220, Math.min(520, width + next.clientX - start)); applyLayout(); };
    const up = () => { window.removeEventListener('pointermove', move); bus.emit('layout:changed', { layout: state.layout }); };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up, { once: true });
  });
  document.getElementById('bottom-resizer')?.addEventListener('pointerdown', (event) => {
    const start = event.clientY; const height = state.layout.bottomHeight;
    const move = (next) => { state.layout.bottomHeight = Math.max(150, Math.min(window.innerHeight - 180, height + start - next.clientY)); applyLayout(); };
    const up = () => { window.removeEventListener('pointermove', move); bus.emit('layout:changed', { layout: state.layout }); };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up, { once: true });
  });
  bus.on('search:focus', ({ replace: showReplace = false } = {}) => { selectActivity('search', { force: true }); requestAnimationFrame(() => { const fields = document.querySelectorAll('#sidebar-views input'); fields[0]?.focus(); if (fields[1]) fields[1].hidden = !showReplace; }); });
  bus.on('workspace:opened', renderActivity); bus.on('workspace:closed', renderActivity); watch('workspace', renderActivity);
  applyLayout(); renderActivity();
}




