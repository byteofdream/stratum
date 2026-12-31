/** Local extension management and a permission-gated, opaque-origin runtime. */
import { state } from '../core/state.js';
import { bus } from '../core/events.js';
import { invoke, pickFolder } from '../core/tauri.js';
import { joinPath } from '../core/paths.js';
import { registerCommand } from '../core/commands.js';
import { updateConfig } from '../workspace/settings.js';
import { openFile } from '../editor/tabs.js';
import { el, icon, replace } from '../ui/dom.js';
import { openDialog, confirmDialog } from '../ui/dialogs.js';
import { notify } from '../ui/notifications.js';
import { logger } from '../core/logger.js';

const PERMISSIONS = {
  commands: 'Contribute commands to the STRATUM Command Palette.',
  notifications: 'Show STRATUM notifications.',
  'workspace.read': 'Read text files inside the active workspace.',
  'workspace.write': 'Write text files inside the active workspace.',
  'editor.open': 'Open files from the active workspace in the editor.',
};
const runtimes = new Map();
const MAX_SOURCE_CHARS = 512 * 1024;
let host = null;

function records() { return Array.isArray(state.config?.extensions) ? state.config.extensions : []; }
function saveRecords(next) { updateConfig((draft) => { draft.extensions = next; }); }
function validRelativePath(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 1024) throw new Error('A relative workspace path is required.');
  const path = value.replace(/\\/g, '/');
  if (path.startsWith('/') || /^[A-Za-z]:/.test(path) || path.split('/').some((part) => part === '..' || part === '')) throw new Error('Extension paths must stay inside the workspace.');
  return path;
}
async function readAt(root, relative) {
  return (await invoke('read_file', { root, path: joinPath(root, relative) })).content;
}
function permissionDialog(manifest, initial = []) {
  const checks = new Map();
  const body = el('div', { class: 'extension-permissions' },
    el('p', { class: 'dialog__message', text: 'Choose what this extension can ask STRATUM to do. File access is limited to the active workspace.' }),
    ...manifest.permissions.map((permission) => {
      const input = el('input', { type: 'checkbox', checked: initial.includes(permission) });
      checks.set(permission, input);
      return el('label', { class: 'extension-permission' }, input, el('span', {}, el('strong', { text: permission }), el('small', { text: PERMISSIONS[permission] })));
    }));
  return openDialog({ title: 'Permissions for ' + manifest.name, subtitle: manifest.name + ' ' + manifest.version, iconName: 'shield', body,
    actions: [{ label: 'Cancel', variant: 'text', value: null }, { label: 'Allow Selected', variant: 'filled', value: 'allow', onClick: () => [...checks].filter(([, input]) => input.checked).map(([name]) => name) }] })
    .then((value) => Array.isArray(value) ? value : null);
}
async function loadManifest(folder) {
  const raw = await readAt(folder, 'extension.json');
  if (raw.length > 64 * 1024) throw new Error('extension.json is larger than 64 KB.');
  let manifest;
  try { manifest = JSON.parse(raw); } catch (error) { throw new Error('Invalid extension.json: ' + error.message); }
  if (!manifest || typeof manifest !== 'object' || !/^[a-z0-9][a-z0-9._-]{1,63}$/.test(manifest.id || '')) throw new Error('Manifest id must use 2–64 lowercase letters, numbers, dots, underscores or hyphens.');
  if (typeof manifest.name !== 'string' || !manifest.name.trim() || manifest.name.length > 80) throw new Error('Manifest name must be 1–80 characters.');
  if (typeof manifest.version !== 'string' || manifest.version.length > 32) throw new Error('Manifest version is required.');
  if (manifest.main !== undefined && manifest.main !== 'main.js') throw new Error('This API version loads main.js only.');
  if (manifest.styles !== undefined && manifest.styles !== 'styles.css') throw new Error('This API version loads styles.css only.');
  if (!Array.isArray(manifest.permissions || [])) throw new Error('Manifest permissions must be an array.');
  manifest.permissions = [...new Set(manifest.permissions || [])];
  const unknown = manifest.permissions.filter((permission) => !(permission in PERMISSIONS));
  if (unknown.length) throw new Error('Unknown permission: ' + unknown.join(', '));
  return manifest;
}

function createRuntime(record, source, css) {
  const frame = document.createElement('iframe');
  frame.className = 'extension-runtime';
  frame.title = record.name + ' extension runtime';
  frame.setAttribute('sandbox', 'allow-scripts');
  const channel = crypto.randomUUID();
  const escapedSource = JSON.stringify(source).replace(/</g, '\\u003c');
  const escapedCss = css.replace(/</g, '\\3c ');
  frame.srcdoc = '<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'unsafe-inline\' \'unsafe-eval\'; style-src \'unsafe-inline\'; img-src data:; connect-src \'none\'; font-src \'none\'; object-src \'none\'; base-uri \'none\'; form-action \'none\'"><style>' + escapedCss + '</style></head><body><script>(() => {'
    + 'const channel=' + JSON.stringify(channel) + '; const source=' + escapedSource + '; const pending=new Map(); const callbacks=new Map(); let seq=0;'
    + 'const send=(m)=>parent.postMessage({__stratumExtension:channel,...m},"*");'
    + 'const request=(method,args)=>new Promise((resolve,reject)=>{const id=++seq;const timer=setTimeout(()=>{pending.delete(id);reject(new Error("STRATUM extension request timed out."))},15000);pending.set(id,{resolve,reject,timer});send({type:"request",id,method,args})});'
    + 'addEventListener("message",async(event)=>{if(event.source!==parent||event.data?.__stratumExtension!==channel)return;const m=event.data;if(m.type==="reply"){const p=pending.get(m.id);if(!p)return;clearTimeout(p.timer);pending.delete(m.id);m.ok?p.resolve(m.value):p.reject(new Error(m.error||"Extension request failed."))}if(m.type==="runCommand"){try{const callback=callbacks.get(m.key);if(!callback)throw new Error("Command callback unavailable.");const value=await callback();send({type:"reply",id:m.id,ok:true,value:value??null})}catch(error){send({type:"reply",id:m.id,ok:false,error:String(error?.message??error)})}}});'
    + 'const api=Object.freeze({registerCommand(key,title,callback,description=""){if(typeof key!=="string"||typeof title!=="string"||typeof callback!=="function")throw new TypeError("registerCommand(key,title,callback) expected.");callbacks.set(key,callback);send({type:"registerCommand",key,title,description})},notify(message,type="info"){return request("notify",{message:String(message),type})},log(message){return request("log",{message:String(message)})},readFile(path){return request("workspace.readFile",{path})},writeFile(path,content){return request("workspace.writeFile",{path,content:String(content)})},openFile(path){return request("editor.openFile",{path})}});'
    + 'try{new Function("stratum",source)(api)}catch(error){send({type:"runtimeError",error:String(error?.stack||error)})}'
    + '})();</script></body></html>';
  document.body.appendChild(frame);
  const runtime = { id: record.id, frame, channel, commands: [], pending: new Map(), closed: false };
  runtime.listener = (event) => handleRuntimeMessage(runtime, event);
  window.addEventListener('message', runtime.listener);
  runtimes.set(record.id, runtime);
  return runtime;
}
function reply(runtime, id, ok, value = null, error = '') {
  runtime.frame.contentWindow?.postMessage({ __stratumExtension: runtime.channel, type: 'reply', id, ok, value, error }, '*');
}
function hasPermission(record, permission) { return record.grantedPermissions.includes(permission); }
function handleRuntimeMessage(runtime, event) {
  if (runtime.closed || event.source !== runtime.frame.contentWindow || event.data?.__stratumExtension !== runtime.channel) return;
  const message = event.data;
  if (message.type === 'reply') {
    const pending = runtime.pending.get(message.id);
    if (!pending) return;
    clearTimeout(pending.timer); runtime.pending.delete(message.id);
    message.ok ? pending.resolve(message.value) : pending.reject(new Error(message.error || 'Extension command failed.'));
    return;
  }
  if (message.type === 'registerCommand') {
    const record = records().find((item) => item.id === runtime.id);
    if (!record || !hasPermission(record, 'commands') || runtime.commands.length >= 40 || !/^[a-z0-9._-]{1,64}$/i.test(message.key || '') || typeof message.title !== 'string') return;
    const dispose = registerCommand({ id: 'extension.' + record.id + '.' + message.key, title: message.title.slice(0, 100), description: String(message.description || '').slice(0, 240), category: record.name, icon: 'extension', handler: () => requestRuntime(runtime, 'runCommand', { key: message.key }) });
    runtime.commands.push(dispose); return;
  }
  if (message.type === 'runtimeError') { logger.error('Extension ' + runtime.id + ' failed', message.error); notify.error(String(message.error).slice(0, 500), { title: runtime.id + ' extension error' }); return; }
  if (message.type === 'request' && Number.isInteger(message.id)) {
    handleRequest(runtime, message).then((value) => reply(runtime, message.id, true, value), (error) => reply(runtime, message.id, false, null, String(error?.message ?? error)));
  }
}
function requestRuntime(runtime, type, payload) {
  const id = crypto.randomUUID();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { runtime.pending.delete(id); reject(new Error('Extension command timed out.')); }, 30000);
    runtime.pending.set(id, { resolve, reject, timer });
    runtime.frame.contentWindow?.postMessage({ __stratumExtension: runtime.channel, type, id, ...payload }, '*');
  });
}
async function handleRequest(runtime, message) {
  const record = records().find((item) => item.id === runtime.id);
  if (!record || !record.enabled) throw new Error('This extension is disabled.');
  const args = message.args || {};
  if (message.method === 'log') { logger.info('[' + record.name + '] ' + String(args.message || '').slice(0, 2000)); return true; }
  if (message.method === 'notify') {
    if (!hasPermission(record, 'notifications')) throw new Error('The notifications permission was not granted.');
    const type = ['info', 'success', 'warning', 'error'].includes(args.type) ? args.type : 'info';
    notify(String(args.message || '').slice(0, 500), { type, title: record.name }); return true;
  }
  if (message.method === 'workspace.readFile' || message.method === 'workspace.writeFile') {
    const permission = message.method === 'workspace.readFile' ? 'workspace.read' : 'workspace.write';
    if (!hasPermission(record, permission)) throw new Error('The ' + permission + ' permission was not granted.');
    if (!state.workspace) throw new Error('Open a workspace first.');
    const path = validRelativePath(args.path); const absolute = joinPath(state.workspace.root, path);
    if (message.method === 'workspace.readFile') return (await invoke('read_file', { root: state.workspace.root, path: absolute })).content;
    if (typeof args.content !== 'string' || args.content.length > 8 * 1024 * 1024) throw new Error('Extension file writes are limited to 8 MB.');
    await invoke('write_file', { root: state.workspace.root, path: absolute, content: args.content });
    bus.emit('files:changed'); return true;
  }
  if (message.method === 'editor.openFile') {
    if (!hasPermission(record, 'editor.open')) throw new Error('The editor.open permission was not granted.');
    if (!state.workspace) throw new Error('Open a workspace first.');
    await openFile(joinPath(state.workspace.root, validRelativePath(args.path)), { preview: false }); return true;
  }
  throw new Error('Unknown extension API method.');
}
function stopRuntime(id) {
  const runtime = runtimes.get(id); if (!runtime) return;
  runtime.closed = true; window.removeEventListener('message', runtime.listener);
  for (const dispose of runtime.commands) dispose();
  for (const pending of runtime.pending.values()) { clearTimeout(pending.timer); pending.reject(new Error('Extension stopped.')); }
  runtime.frame.remove(); runtimes.delete(id);
}
async function startExtension(record) {
  if (runtimes.has(record.id)) return;
  const main = await readAt(record.path, 'main.js');
  if (main.length > MAX_SOURCE_CHARS) throw new Error('main.js exceeds the 512 KB runtime limit.');
  let css = '';
  try { css = await readAt(record.path, 'styles.css'); } catch { /* styles.css is optional */ }
  createRuntime(record, main, css.slice(0, MAX_SOURCE_CHARS));
}
async function toggleExtension(id, enabled) {
  const record = records().find((item) => item.id === id); if (!record) return;
  saveRecords(records().map((item) => item.id === id ? { ...item, enabled } : item));
  if (!enabled) { stopRuntime(id); notify.info(record.name + ' disabled.'); render(); return; }
  try { await startExtension({ ...record, enabled: true }); notify.success(record.name + ' enabled.'); }
  catch (error) { saveRecords(records().map((item) => item.id === id ? { ...item, enabled: false } : item)); notify.error(error?.message ?? String(error), { title: 'Could not start ' + record.name }); }
  render();
}
async function installExtension() {
  const folder = await pickFolder({ title: 'Select an STRATUM extension folder' }); if (!folder) return;
  try {
    const manifest = await loadManifest(folder);
    if (records().some((item) => item.id === manifest.id)) throw new Error('Extension id "' + manifest.id + '" is already installed.');
    const main = await readAt(folder, 'main.js');
    if (main.length > MAX_SOURCE_CHARS) throw new Error('main.js exceeds the 512 KB limit.');
    const grantedPermissions = await permissionDialog(manifest);
    if (!grantedPermissions) return;
    const record = { id: manifest.id, name: manifest.name.trim(), version: manifest.version, description: String(manifest.description || '').slice(0, 300), path: folder, requestedPermissions: manifest.permissions, grantedPermissions, enabled: true };
    saveRecords([...records(), record]); await startExtension(record);
    notify.success(record.name + ' installed and enabled.'); render();
  } catch (error) { notify.error(error?.message ?? String(error), { title: 'Could not install extension' }); }
}
async function editPermissions(record) {
  const granted = await permissionDialog({ name: record.name, version: record.version, permissions: record.requestedPermissions }, record.grantedPermissions);
  if (!granted) return;
  saveRecords(records().map((item) => item.id === record.id ? { ...item, grantedPermissions: granted } : item));
  if (record.enabled) { stopRuntime(record.id); try { await startExtension(records().find((item) => item.id === record.id)); } catch (error) { notify.error(String(error), { title: 'Extension restart failed' }); } }
  render();
}
async function removeExtension(record) {
  const confirmed = await confirmDialog({ title: 'Remove ' + record.name + '?', message: 'This removes the extension from STRATUM. Its source folder will not be deleted.', confirmLabel: 'Remove Extension', iconName: 'extension' });
  if (!confirmed) return;
  stopRuntime(record.id); saveRecords(records().filter((item) => item.id !== record.id)); render(); notify.success(record.name + ' removed.');
}
function extensionCard(record) {
  const toggle = el('input', { type: 'checkbox', checked: record.enabled, 'aria-label': (record.enabled ? 'Disable ' : 'Enable ') + record.name, onChange: (event) => toggleExtension(record.id, event.currentTarget.checked) });
  return el('article', { class: 'extension-card' },
    el('div', { class: 'extension-card__top' }, el('div', { class: 'extension-card__icon' }, icon('extension')), el('label', { class: 'extension-toggle' }, toggle, el('span', { class: 'extension-toggle__track' }))),
    el('div', { class: 'extension-card__name', text: record.name }),
    el('div', { class: 'extension-card__description', text: record.description || 'Local STRATUM extension' }),
    el('div', { class: 'extension-card__meta', text: record.id + ' · v' + record.version + ' · ' + (record.enabled ? 'Enabled' : 'Disabled') }),
    el('div', { class: 'extension-card__permissions' }, ...(record.grantedPermissions.length ? record.grantedPermissions.map((permission) => el('span', { class: 'extension-chip', text: permission })) : [el('span', { class: 'extension-chip', text: 'No permissions granted' })])),
    el('div', { class: 'extension-card__actions' }, el('button', { type: 'button', class: 'btn btn--text btn--sm', onClick: () => editPermissions(record) }, 'Permissions'), el('button', { type: 'button', class: 'btn btn--text btn--sm', onClick: () => removeExtension(record) }, 'Remove')));
}
function render() {
  if (!host) return;
  replace(host, el('div', { class: 'sidebar-view extensions-view' },
    el('div', { class: 'sidebar-header' }, el('span', { class: 'sidebar-title', text: 'Extensions' }), el('button', { type: 'button', class: 'icon-btn icon-btn--sm', 'aria-label': 'Install extension', 'data-tooltip': 'Install from folder', onClick: installExtension }, icon('add'))),
    el('div', { class: 'sidebar-body extensions-list' },
      el('div', { class: 'extensions-intro' }, icon('shield', { size: 'sm' }), el('span', { text: 'Extensions run in a sandbox. Capabilities require your approval.' })),
      records().length ? records().map(extensionCard) : el('div', { class: 'panel-empty' }, icon('extension', { size: 'lg' }), el('div', { class: 'panel-empty__title', text: 'No extensions installed' }), el('div', { class: 'panel-empty__text', text: 'Install a folder containing extension.json and main.js.' })))));
}
export function mountExtensions(container) { host = container; render(); }
export async function initExtensions() {
  for (const record of records().filter((item) => item.enabled)) {
    try { await startExtension(record); }
    catch (error) { logger.error('Could not restore extension ' + record.name, error); notify.warning(error?.message ?? String(error), { title: record.name + ' was disabled' }); saveRecords(records().map((item) => item.id === record.id ? { ...item, enabled: false } : item)); }
  }
}
