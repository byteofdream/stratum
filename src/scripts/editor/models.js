/**
 * Owns the Monaco text models backing file tabs. One model exists per file
 * tab; untitled buffers get in-memory URIs. The registry also stores each
 * tab's view state (scroll position, folded regions, cursor) so switching tabs
 * feels instant.
 */
import { extensionOf, basename } from '../core/paths.js';

const LANGUAGE_BY_EXTENSION = {
  js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascript',
  ts: 'typescript', tsx: 'typescript', mts: 'typescript', cts: 'typescript',
  json: 'json', jsonc: 'json', json5: 'json',
  html: 'html', htm: 'html', xhtml: 'html', vue: 'html', svelte: 'html',
  css: 'css', scss: 'scss', less: 'less',
  md: 'markdown', mdx: 'markdown', markdown: 'markdown',
  xml: 'xml', svg: 'xml', xsd: 'xml', xsl: 'xml', xslt: 'xml', plist: 'xml',
  py: 'python', pyw: 'python', pyi: 'python',
  rs: 'rust', go: 'go', java: 'java', kt: 'kotlin', kts: 'kotlin', scala: 'scala',
  c: 'c', h: 'c', cpp: 'cpp', cc: 'cpp', cxx: 'cpp', hpp: 'cpp', hh: 'cpp',
  cs: 'csharp', php: 'php', rb: 'ruby', swift: 'swift', dart: 'dart', lua: 'lua', r: 'r',
  pl: 'perl', pm: 'perl', ex: 'elixir', exs: 'elixir', fs: 'fsharp', fsx: 'fsharp',
  sh: 'shell', bash: 'shell', zsh: 'shell', fish: 'shell',
  ps1: 'powershell', psm1: 'powershell',
  bat: 'bat', cmd: 'bat',
  sql: 'sql', mysql: 'mysql', pgsql: 'pgsql',
  yaml: 'yaml', yml: 'yaml',
  toml: 'ini', ini: 'ini', conf: 'ini', cfg: 'ini', properties: 'ini', env: 'ini',
  graphql: 'graphql', gql: 'graphql', proto: 'protobuf',
  tcl: 'tcl', vb: 'vb', sol: 'solidity', wgsl: 'wgsl', hcl: 'hcl', tf: 'hcl',
  ml: 'ocaml', mli: 'ocaml', jl: 'julia', pq: 'powerquery', m: 'objective-c', mm: 'objective-c',
  pas: 'pascal', d: 'd', tex: 'latex', latex: 'latex',
};

const LANGUAGE_BY_NAME = {
  dockerfile: 'dockerfile',
  containerfile: 'dockerfile',
  makefile: 'plaintext',
  'cmakelists.txt': 'plaintext',
  'cargo.toml': 'ini',
  '.gitignore': 'plaintext',
  '.gitattributes': 'plaintext',
  '.editorconfig': 'ini',
  '.env': 'ini',
  'tauri.conf.json': 'json',
  'package.json': 'json',
  '.bashrc': 'shell',
  '.zshrc': 'shell',
  '.profile': 'shell',
};

export function languageForPath(pathOrName, fallback = 'plaintext') {
  const base = basename(pathOrName ?? '').toLowerCase();
  if (!base) return fallback;
  if (LANGUAGE_BY_NAME[base]) return LANGUAGE_BY_NAME[base];
  const ext = extensionOf(base);
  return LANGUAGE_BY_EXTENSION[ext] ?? fallback;
}

export function languageLabel(languageId) {
  const labels = {
    plaintext: 'Plain Text', javascript: 'JavaScript', typescript: 'TypeScript',
    json: 'JSON', html: 'HTML', css: 'CSS', scss: 'SCSS', less: 'Less',
    markdown: 'Markdown', xml: 'XML', python: 'Python', rust: 'Rust', go: 'Go',
    java: 'Java', kotlin: 'Kotlin', c: 'C', cpp: 'C++', csharp: 'C#', php: 'PHP',
    ruby: 'Ruby', swift: 'Swift', shell: 'Shell Script', powershell: 'PowerShell',
    bat: 'Batch', sql: 'SQL', yaml: 'YAML', ini: 'INI / Config', dockerfile: 'Dockerfile',
    graphql: 'GraphQL', lua: 'Lua', dart: 'Dart', scala: 'Scala', perl: 'Perl',
  };
  return labels[languageId] ?? (languageId ? languageId.charAt(0).toUpperCase() + languageId.slice(1) : 'Plain Text');
}

/** tabId -> { tabId, model, uri, viewState, disposables } */
const records = new Map();
let monacoRef = null;

export function setMonaco(instance) {
  monacoRef = instance;
}

export function getMonacoRef() {
  return monacoRef;
}

function requireMonaco() {
  if (!monacoRef) throw new Error('Monaco is not loaded yet.');
  return monacoRef;
}

export function createRecord(tab, content) {
  const monaco = requireMonaco();
  const language = tab.language || languageForPath(tab.path ?? tab.name);
  const uri = tab.path
    ? monaco.Uri.file(tab.path)
    : monaco.Uri.parse(`inmemory://stratum/${tab.id}/${encodeURIComponent(tab.name)}`);

  let model = monaco.editor.getModel(uri);
  if (model) {
    if (model.getValue() !== content) model.setValue(content);
    model.setLanguage(language);
  } else {
    model = monaco.editor.createModel(content, language, uri);
  }

  const record = {
    tabId: tab.id,
    model,
    uri,
    uriString: uri.toString(),
    viewState: null,
    disposables: [],
  };
  records.set(tab.id, record);
  return record;
}

export function getRecord(tabId) {
  return records.get(tabId) ?? null;
}

export function getRecordByUri(uriString) {
  for (const record of records.values()) {
    if (record.uriString === uriString) return record;
  }
  return null;
}

export function getRecordByPath(path) {
  for (const record of records.values()) {
    if (record.uri?.scheme === 'file' && record.uri.fsPath === path) return record;
  }
  return null;
}

export function getAllRecords() {
  return [...records.values()];
}

/** Replaces the model of a tab with a fresh one at `newPath`, keeping content. */
export function rebaseRecord(tabId, newPath, language) {
  const monaco = requireMonaco();
  const record = records.get(tabId);
  if (!record) return null;
  const content = record.model.getValue();
  const viewState = record.viewState;
  const oldModel = record.model;
  const uri = monaco.Uri.file(newPath);
  let model = monaco.editor.getModel(uri);
  if (model) {
    if (model.getValue() !== content) model.setValue(content);
    model.setLanguage(language || languageForPath(newPath));
  } else {
    model = monaco.editor.createModel(content, language || languageForPath(newPath), uri);
  }
  for (const disposable of record.disposables) {
    try { disposable.dispose(); } catch { /* already disposed */ }
  }
  record.disposables = [];
  record.model = model;
  record.uri = uri;
  record.uriString = uri.toString();
  record.viewState = viewState;
  if (oldModel && oldModel !== model) {
    // Defer disposal so a listener firing during rebase does not race.
    queueMicrotask(() => { try { oldModel.dispose(); } catch { /* ignore */ } });
  }
  return record;
}

export function disposeRecord(tabId) {
  const record = records.get(tabId);
  if (!record) return;
  records.delete(tabId);
  for (const disposable of record.disposables) {
    try { disposable.dispose(); } catch { /* already disposed */ }
  }
  record.disposables = [];
  try {
    if (!record.model.isDisposed()) record.model.dispose();
  } catch {
    // The model was already disposed elsewhere.
  }
}

export function disposeAllRecords() {
  for (const tabId of [...records.keys()]) disposeRecord(tabId);
}
