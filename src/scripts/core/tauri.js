/**
 * Thin bridge to the Tauri global API. Tauri is configured with
 * `withGlobalTauri: true` so the frontend stays bundler-free and fully local.
 */
function api() {
  const tauri = window.__TAURI__;
  if (!tauri?.core?.invoke) {
    throw new Error('Tauri runtime is not available. Launch STRATUM through `npm run dev` or the built desktop app.');
  }
  return tauri;
}

export function hasTauri() {
  return Boolean(window.__TAURI__?.core?.invoke);
}

export async function invoke(command, args = {}) {
  return api().core.invoke(command, args);
}

export async function listen(eventName, handler) {
  return api().event.listen(eventName, handler);
}

export function getAppWindow() {
  return api().window.getCurrentWindow();
}

export function getAppWebview() {
  return api().webview?.getCurrentWebview?.() ?? null;
}

const optional = (value) => (value === undefined || value === null || value === '' ? undefined : value);

/** Native folder picker via the official dialog plugin. */
export async function pickFolder({ defaultPath, title } = {}) {
  const result = await invoke('plugin:dialog|open', {
    options: {
      directory: true,
      multiple: false,
      defaultPath: optional(defaultPath),
      title: optional(title),
    },
  });
  return typeof result === 'string' && result ? result : null;
}

/** Native single-file picker. */
export async function pickFile({ defaultPath, title } = {}) {
  const result = await invoke('plugin:dialog|open', {
    options: {
      directory: false,
      multiple: false,
      defaultPath: optional(defaultPath),
      title: optional(title),
    },
  });
  return typeof result === 'string' && result ? result : null;
}

/** Native save dialog. Returns the chosen absolute path or null. */
export async function pickSaveFile({ defaultPath, title } = {}) {
  const result = await invoke('plugin:dialog|save', {
    options: {
      defaultPath: optional(defaultPath),
      title: optional(title),
    },
  });
  return typeof result === 'string' && result ? result : null;
}
