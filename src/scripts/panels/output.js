/** Bounded Output panel shared by application and feature logs. */
import { bus } from '../core/events.js';
import { logger } from '../core/logger.js';
import { el, icon, replace } from '../ui/dom.js';
let entries = [];
function add(item) { entries.push({ ...item, time: item.time ?? Date.now() }); if (entries.length > 500) entries.shift(); render(); }
function render() {
  const host = document.getElementById('panel-output'); if (!host) return;
  replace(host, el('div', { class: 'output-list' }, ...entries.map((entry) => {
    const line = el('div', { class: `output-entry output-entry--${entry.level ?? 'info'}` },
      el('time', { text: new Date(entry.time).toLocaleTimeString([], { hour12: false }) }),
      el('span', { class: 'output-entry__source', text: entry.source ?? 'STRATUM' }),
      el('span', { class: 'output-entry__message', text: entry.message ?? '' }));
    if (entry.detail) line.title = String(entry.detail);
    return line;
  })));
  if (!entries.length) host.appendChild(el('div', { class: 'panel-empty__text', text: 'Application and workspace messages will appear here.' }));
  host.scrollTop = host.scrollHeight;
}
export function initOutput() {
  entries = logger.entries().map((entry) => ({ ...entry, source: 'STRATUM' }));
  bus.on('output:log', add); bus.on('log:entry', (entry) => add({ ...entry, source: 'STRATUM' })); render();
}
