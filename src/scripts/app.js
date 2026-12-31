/** STRATUM startup, command routing, shortcuts and window chrome. */
import { bus } from './core/events.js';
import { state } from './core/state.js';
import { invoke, getAppWindow, hasTauri } from './core/tauri.js';
import { logger } from './core/logger.js';
import { registerCommand, executeCommand, getCommands } from './core/commands.js';
import { initConfig, openSettingsDialog, flushConfigSave } from './workspace/settings.js';
import { initWorkspaceManager, refreshRecents, restoreLastWorkspace, closeWorkspace } from './workspace/manager.js';
import { initExplorer } from './explorer/explorer.js';
import { initWelcome } from './ui/welcome.js';
import { initTabs, openFile, newUntitledFile, saveActiveTab } from './editor/tabs.js';
import { initEditorActions } from './editor/actions.js';
import { initEditorSettings } from './editor/settings.js';
import { initEditorContext } from './editor/context.js';
import { initSidebar, selectActivity, toggleSidebar } from './panels/sidebar.js';
import { initStatusbar } from './panels/statusbar.js';
import { initOutput } from './panels/output.js';
import { initTerminal, toggleTerminal } from './terminal/terminal.js';
import { initGit } from './features/git.js';
import { initExtensions } from './features/extensions.js';
import { openDialog } from './ui/dialogs.js';
import { el, icon, replace } from './ui/dom.js';
import { saveWindowState } from './core/storage.js';
import { debounce } from './ui/format.js';
import { notify } from './ui/notifications.js';

function wireCommands() {
  registerCommand({ id:'app.openSettings', title:'Settings', category:'STRATUM', icon:'tune', keybinding:'Ctrl+,', handler:()=>openSettingsDialog() });
  registerCommand({ id:'workbench.quickOpen', title:'Quick Open File', category:'Navigation', icon:'search', keybinding:'Ctrl+P', when:()=>Boolean(state.workspace), handler:()=>quickOpen() });
  registerCommand({ id:'workbench.showCommands', title:'Show Commands', category:'Navigation', icon:'keyboard_command_key', keybinding:'Ctrl+Shift+P', handler:()=>commandPalette() });
  registerCommand({ id:'workbench.toggleSidebar', title:'Toggle Sidebar', category:'View', icon:'left_panel_close', keybinding:'Ctrl+B', handler:()=>toggleSidebar() });
  registerCommand({ id:'workbench.toggleTerminal', title:'Toggle Terminal', category:'View', icon:'terminal', keybinding:'Ctrl+`', handler:()=>toggleTerminal() });
}
function commandPalette() {
  const input=el('input',{class:'field__input',placeholder:'Type a command…',autofocus:true,spellcheck:'false'});
  const list=el('div',{class:'command-list'});
  const render=()=>{const q=input.value.toLowerCase();replace(list,...getCommands().filter(c=>c.showInPalette!==false&&c.title.toLowerCase().includes(q)&&(!c.when||c.when())).slice(0,30).map(c=>el('button',{type:'button',class:'command-item',onClick:()=>{document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}));executeCommand(c.id)}},icon(c.icon,{size:'sm'}),el('span',{text:c.title}),c.keybinding?el('kbd',{text:c.keybinding}):null)));};
  input.addEventListener('input',render); render();
  openDialog({title:'Command Palette',subtitle:'Find and run a STRATUM command',iconName:'keyboard_command_key',body:el('div',{class:'command-palette'},input,list),actions:[{label:'Close',variant:'text',value:false}]});
  setTimeout(()=>input.focus(),0);
}
async function quickOpen(){
  if(!state.workspace)return;
  const files=state.fileIndex;
  if(!files.length){notify.info('No files found in this workspace.');return;}
  const input=el('input',{class:'field__input',placeholder:'Search files by name or path…',autofocus:true});
  const list=el('div',{class:'command-list'});
  const render=()=>{const q=input.value.toLowerCase();replace(list,...files.filter(f=>(f.relative??f.path).toLowerCase().includes(q)).slice(0,40).map(f=>el('button',{type:'button',class:'command-item',onClick:()=>{document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}));openFile(f.path)}},icon('description',{size:'sm'}),el('span',{text:f.relative??f.path}))))};
  input.addEventListener('input',render);render(); await openDialog({title:'Quick Open',subtitle:state.workspace.name,iconName:'search',body:el('div',{class:'command-palette'},input,list),actions:[{label:'Close',variant:'text',value:false}]});
}
function wireChrome(){
  const w=()=>getAppWindow();
  document.getElementById('btn-minimize')?.addEventListener('click',()=>w().minimize());
  document.getElementById('btn-maximize')?.addEventListener('click',async()=>{await w().toggleMaximize();updateMaximizeIcon()});
  document.getElementById('btn-close')?.addEventListener('click',()=>getAppWindow().close());
  document.getElementById('titlebar')?.addEventListener('dblclick',e=>{if(e.target.closest('button'))return;w().toggleMaximize().then(updateMaximizeIcon)});
  const title=()=>{const project=document.getElementById('titlebar-project-name');if(project)project.textContent=state.workspace?.name??'No workspace';const path=document.getElementById('titlebar-path');if(path)path.textContent=state.workspace?.root??'A new layer of development';};
  bus.on('workspace:opened',title);bus.on('workspace:closed',title);bus.on('tabs:changed',title);title();
  if (hasTauri()) {
    const persistBounds = debounce(async () => {
      try {
        const win = w(); const maximized = await win.isMaximized();
        const position = await win.outerPosition(); const size = await win.outerSize();
        await saveWindowState({ x: position.x, y: position.y, width: size.width, height: size.height, maximized });
      } catch (error) { logger.warn('Could not save window bounds', error); }
    }, 450);
    w().onResized(persistBounds).catch(() => {}); w().onMoved(persistBounds).catch(() => {});
    w().onCloseRequested(async (event) => {
      event.preventDefault();
      const proceed = await closeWorkspace();
      if (!proceed) return;
      persistBounds.cancel(); await flushConfigSave();
      try { const win = w(); const position = await win.outerPosition(); const size = await win.outerSize(); await saveWindowState({ x: position.x, y: position.y, width: size.width, height: size.height, maximized: await win.isMaximized() }); } catch (error) { logger.warn('Could not save final window bounds', error); }
      await w().destroy();
    }).catch((error) => logger.warn('Could not register close handler', error));
  }
}
async function updateMaximizeIcon(){try{const max=await getAppWindow().isMaximized();const i=document.getElementById('btn-maximize-icon');if(i)i.textContent=max?'filter_none':'crop_square'}catch{}}
function wireKeys() {
  document.addEventListener('keydown', (event) => {
    if (event.defaultPrevented || event.altKey || event.metaKey) return;
    const key = event.key.toLowerCase();
    if (event.ctrlKey && event.shiftKey && key === 'p') { event.preventDefault(); executeCommand('workbench.showCommands'); }
    else if (event.ctrlKey && event.shiftKey && key === 'o') { event.preventDefault(); executeCommand('workspace.newProject'); }
    else if (event.ctrlKey && event.shiftKey && key === 'f') { event.preventDefault(); bus.emit('search:focus', { replace: false }); }
    else if (event.ctrlKey && event.shiftKey && key === 's') { event.preventDefault(); executeCommand('file.saveAs'); }
    else if (event.ctrlKey && !event.shiftKey && key === 'p') { event.preventDefault(); executeCommand('workbench.quickOpen'); }
    else if (event.ctrlKey && !event.shiftKey && key === 'o') { event.preventDefault(); executeCommand('workspace.openFolder'); }
    else if (event.ctrlKey && !event.shiftKey && key === 'f') { event.preventDefault(); bus.emit('search:focus', { replace: false }); }
    else if (event.ctrlKey && !event.shiftKey && key === 'h') { event.preventDefault(); bus.emit('search:focus', { replace: true }); }
    else if (event.ctrlKey && key === ',') { event.preventDefault(); executeCommand('app.openSettings'); }
    else if (event.ctrlKey && key === 'b') { event.preventDefault(); toggleSidebar(); }
    else if (event.ctrlKey && key === '`') { event.preventDefault(); toggleTerminal(); }
    else if (event.ctrlKey && key === 'n' && !event.shiftKey) { event.preventDefault(); newUntitledFile(); }
    else if (event.ctrlKey && key === 's') { event.preventDefault(); saveActiveTab(); }
    else if (event.ctrlKey && key === '1') { event.preventDefault(); selectActivity('explorer'); }
    else if (event.ctrlKey && key === '2') { event.preventDefault(); selectActivity('search'); }
    else if (event.ctrlKey && key === '3') { event.preventDefault(); selectActivity('git'); }
    else if (event.ctrlKey && key === '4') { event.preventDefault(); selectActivity('extensions'); }
  });
}async function boot(){
  const splashStarted = performance.now();
  try{
    wireChrome();wireKeys();wireCommands();
    await initConfig();
    initSidebar();initStatusbar();initOutput();initWelcome();initExplorer();initTabs();initEditorActions();initEditorSettings();initEditorContext();initGit();initTerminal();initWorkspaceManager();await initExtensions();
    await refreshRecents();
    await restoreLastWorkspace();
    logger.info('STRATUM is ready.');
  }catch(error){logger.error('STRATUM could not start',error);notify.error(error?.message??String(error),{title:'Startup failed',duration:0});}
  finally {
    const remaining = Math.max(0, 2000 - (performance.now() - splashStarted));
    if (remaining) await new Promise((resolve) => setTimeout(resolve, remaining));
    document.getElementById('startup-splash')?.classList.add('is-leaving');
    setTimeout(() => document.getElementById('startup-splash')?.remove(), 300);
  }
}
window.addEventListener('DOMContentLoaded',boot,{once:true});








