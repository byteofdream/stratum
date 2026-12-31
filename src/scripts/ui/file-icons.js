/**
 * Maps file names to Material Symbols Rounded glyph names. Used by the
 * explorer, tabs, breadcrumbs, Quick Open and search results so a file type
 * looks the same everywhere.
 */
import { basename } from '../core/paths.js';

const BY_EXTENSION = {
  // Web
  html: 'html', htm: 'html', xhtml: 'html',
  css: 'css', scss: 'css', sass: 'css', less: 'css',
  js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascript',
  ts: 'code', tsx: 'code', mts: 'code', cts: 'code',
  vue: 'code', svelte: 'code', astro: 'code',
  // Data / config
  json: 'data_object', jsonc: 'data_object', json5: 'data_object',
  yaml: 'data_object', yml: 'data_object', toml: 'settings', ini: 'settings',
  conf: 'settings', cfg: 'settings', properties: 'settings', env: 'settings',
  xml: 'code', svg: 'image', csv: 'table', tsv: 'table',
  sql: 'database', db: 'database', sqlite: 'database', sqlite3: 'database',
  graphql: 'data_object', gql: 'data_object', proto: 'data_object',
  // Docs
  md: 'article', mdx: 'article', markdown: 'article',
  txt: 'description', log: 'description', rst: 'article', tex: 'article',
  pdf: 'picture_as_pdf', doc: 'description', docx: 'description',
  // Source
  py: 'code', pyw: 'code', pyi: 'code',
  rs: 'code', go: 'code', java: 'code', kt: 'code', kts: 'code', scala: 'code',
  c: 'code', h: 'code', cpp: 'code', cc: 'code', cxx: 'code', hpp: 'code', hh: 'code', cs: 'code',
  rb: 'code', php: 'code', swift: 'code', dart: 'code', lua: 'code', r: 'code',
  pl: 'code', pm: 'code', ex: 'code', exs: 'code', erl: 'code', hs: 'code', clj: 'code',
  sh: 'terminal', bash: 'terminal', zsh: 'terminal', fish: 'terminal',
  ps1: 'terminal', psm1: 'terminal', bat: 'terminal', cmd: 'terminal',
  dll: 'settings', so: 'settings', dylib: 'settings', exe: 'settings', o: 'settings', a: 'settings',
  // Assets
  png: 'image', jpg: 'image', jpeg: 'image', gif: 'image', webp: 'image', bmp: 'image',
  ico: 'image', tif: 'image', tiff: 'image', avif: 'image',
  mp3: 'audio_file', wav: 'audio_file', ogg: 'audio_file', flac: 'audio_file', m4a: 'audio_file',
  mp4: 'movie', mkv: 'movie', mov: 'movie', webm: 'movie', avi: 'movie',
  woff: 'font_download', woff2: 'font_download', ttf: 'font_download', otf: 'font_download', eot: 'font_download',
  zip: 'folder_zip', tar: 'folder_zip', gz: 'folder_zip', tgz: 'folder_zip', '7z': 'folder_zip', rar: 'folder_zip', bz2: 'folder_zip', xz: 'folder_zip',
  lock: 'lock', gitignore: 'settings', gitattributes: 'settings', gitmodules: 'settings',
  dockerfile: 'deploy_code', makefile: 'settings', cmake: 'settings', gradle: 'settings',
};

const BY_NAME = {
  dockerfile: 'deploy_code',
  containerfile: 'deploy_code',
  makefile: 'settings',
  'cmakelists.txt': 'settings',
  'package.json': 'data_object',
  'package-lock.json': 'lock',
  'cargo.toml': 'settings',
  'cargo.lock': 'lock',
  'tauri.conf.json': 'settings',
  '.gitignore': 'settings',
  '.gitattributes': 'settings',
  '.editorconfig': 'settings',
  '.env': 'key',
  '.env.local': 'key',
  license: 'article',
  'license.md': 'article',
  'license.txt': 'article',
  readme: 'article',
  'readme.md': 'article',
  'readme.txt': 'article',
  'robots.txt': 'description',
};

export function fileIcon(name, { isDir = false, expanded = false } = {}) {
  if (isDir) {
    const lower = String(name ?? '').toLowerCase();
    if (['node_modules', 'vendor', 'target', 'dist', 'build', '__pycache__'].includes(lower)) return 'folder_managed';
    if (['.git', '.github', '.stratum', '.vscode', '.idea'].includes(lower)) return 'settings';
    return expanded ? 'folder_open' : 'folder';
  }
  const base = basename(name ?? '').toLowerCase();
  if (BY_NAME[base]) return BY_NAME[base];
  const dot = base.lastIndexOf('.');
  if (dot > 0) {
    const ext = base.slice(dot + 1);
    if (BY_EXTENSION[ext]) return BY_EXTENSION[ext];
  }
  return 'draft';
}

/** Utility for UI badges such as tabs and palette. */
export function prettyExtension(name) {
  const base = basename(name ?? '');
  const dot = base.lastIndexOf('.');
  if (dot <= 0) return '';
  return base.slice(dot + 1).toUpperCase();
}
