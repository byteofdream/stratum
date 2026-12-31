/**
 * Lazy loader for large local vendor bundles (Monaco Editor and xterm.js).
 * The welcome screen never pays for these libraries until the user opens a
 * file or the terminal panel.
 */
const stylesheets = new Map();
const scripts = new Map();
let monacoPromise = null;
let xtermPromise = null;

export function loadStylesheet(href) {
  if (stylesheets.has(href)) return stylesheets.get(href);
  const promise = new Promise((resolve, reject) => {
    const existing = document.querySelector(`link[rel="stylesheet"][href="${CSS.escape(href)}"]`);
    if (existing) {
      resolve();
      return;
    }
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = href;
    link.addEventListener('load', () => resolve(), { once: true });
    link.addEventListener('error', () => reject(new Error(`Failed to load stylesheet: ${href}`)), { once: true });
    document.head.appendChild(link);
  });
  stylesheets.set(href, promise);
  return promise;
}

export function loadScript(src) {
  if (scripts.has(src)) return scripts.get(src);
  const promise = new Promise((resolve, reject) => {
    const existing = document.querySelector(`script[data-vendor-src="${CSS.escape(src)}"]`);
    if (existing) {
      resolve();
      return;
    }
    const script = document.createElement('script');
    script.src = src;
    script.async = false;
    script.dataset.vendorSrc = src;
    script.addEventListener('load', () => resolve(), { once: true });
    script.addEventListener('error', () => reject(new Error(`Failed to load script: ${src}`)), { once: true });
    document.head.appendChild(script);
  });
  scripts.set(src, promise);
  return promise;
}

/** Lazily loads Monaco's AMD build from src/vendor/monaco-editor. */
export function loadMonaco() {
  if (monacoPromise) return monacoPromise;
  monacoPromise = (async () => {
    await loadScript('./vendor/monaco-editor/vs/loader.js');
    const loader = globalThis.require;
    if (typeof loader !== 'function' || typeof loader.config !== 'function') {
      throw new Error('Monaco AMD loader did not initialize.');
    }
    const vsPath = new URL('./vendor/monaco-editor/vs', document.baseURI).href.replace(/\/$/, '');
    loader.config({
      paths: { vs: vsPath },
      'vs/nls': { availableLanguages: { '*': 'en' } },
    });
    await new Promise((resolve, reject) => {
      loader(
        ['vs/editor/editor.main'],
        () => resolve(),
        (error) => reject(error instanceof Error ? error : new Error(`Monaco failed to load: ${String(error)}`)),
      );
    });
    if (!globalThis.monaco?.editor) {
      throw new Error('Monaco loaded without an editor API.');
    }
    return globalThis.monaco;
  })().catch((error) => {
    monacoPromise = null;
    throw error;
  });
  return monacoPromise;
}

/** Lazily imports local xterm.js ES modules without relying on window globals. */
export function loadXterm() {
  if (xtermPromise) return xtermPromise;
  xtermPromise = (async () => {
    await loadStylesheet('./vendor/xterm/xterm.css');
    const [xterm, fitModule, linksModule] = await Promise.all([
      import(new URL('../../vendor/xterm/xterm.mjs', import.meta.url)),
      import(new URL('../../vendor/xterm/addon-fit.mjs', import.meta.url)),
      import(new URL('../../vendor/xterm/addon-web-links.mjs', import.meta.url)),
    ]);
    if (!xterm.Terminal || !fitModule.FitAddon) {
      throw new Error('xterm.js modules did not expose the expected exports.');
    }
    return { Terminal: xterm.Terminal, FitAddon: fitModule.FitAddon, WebLinksAddon: linksModule.WebLinksAddon };
  })().catch((error) => {
    xtermPromise = null;
    throw error;
  });
  return xtermPromise;
}
