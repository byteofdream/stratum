#!/usr/bin/env node
/**
 * Copies the runtime pieces of third-party packages into src/vendor and
 * src/assets/fonts. STRATUM never loads libraries from a CDN: everything the
 * webview needs is shipped locally and refreshed by this script.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const nm = path.join(root, 'node_modules');
const src = path.join(root, 'src');
const force = process.argv.includes('--force');

const pkg = (name) => JSON.parse(fs.readFileSync(path.join(nm, name, 'package.json'), 'utf8'));

const versions = {
  monaco: pkg('monaco-editor').version,
  xterm: pkg('@xterm/xterm').version,
  fit: pkg('@xterm/addon-fit').version,
  links: pkg('@xterm/addon-web-links').version,
  symbols: pkg('material-symbols').version,
  roboto: pkg('@fontsource/roboto').version,
  mono: pkg('@fontsource/jetbrains-mono').version,
};

const marker = path.join(src, 'vendor', '.vendor-version');
const stamp = JSON.stringify(versions);
if (!force && fs.existsSync(marker) && fs.readFileSync(marker, 'utf8') === stamp) {
  console.log('[vendor] assets are up to date');
  process.exit(0);
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function copyFile(from, to) {
  ensureDir(path.dirname(to));
  fs.copyFileSync(from, to);
}

function copyTree(from, to, skip = () => false) {
  ensureDir(to);
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const source = path.join(from, entry.name);
    const destination = path.join(to, entry.name);
    if (skip(source, entry)) continue;
    if (entry.isDirectory()) copyTree(source, destination, skip);
    else copyFile(source, destination);
  }
}

console.log('[vendor] copying Monaco EditorвЂ¦');
copyTree(
  path.join(nm, 'monaco-editor', 'min', 'vs'),
  path.join(src, 'vendor', 'monaco-editor', 'vs'),
  (file, entry) => entry.isFile() && (file.endsWith('.map') || file.endsWith('.d.ts')),
);

console.log('[vendor] copying xterm.jsвЂ¦');
copyFile(path.join(nm, '@xterm/xterm/lib/xterm.js'), path.join(src, 'vendor/xterm/xterm.js'));
copyFile(path.join(nm, '@xterm/xterm/lib/xterm.mjs'), path.join(src, 'vendor/xterm/xterm.mjs'));
copyFile(path.join(nm, '@xterm/xterm/css/xterm.css'), path.join(src, 'vendor/xterm/xterm.css'));
copyFile(path.join(nm, '@xterm/addon-fit/lib/addon-fit.js'), path.join(src, 'vendor/xterm/addon-fit.js'));
copyFile(path.join(nm, '@xterm/addon-fit/lib/addon-fit.mjs'), path.join(src, 'vendor/xterm/addon-fit.mjs'));
copyFile(path.join(nm, '@xterm/addon-web-links/lib/addon-web-links.js'), path.join(src, 'vendor/xterm/addon-web-links.js'));
copyFile(path.join(nm, '@xterm/addon-web-links/lib/addon-web-links.mjs'), path.join(src, 'vendor/xterm/addon-web-links.mjs'));

console.log('[vendor] copying fontsвЂ¦');
const fonts = path.join(src, 'assets/fonts');
ensureDir(fonts);
for (const weight of [400, 500, 700]) {
  copyFile(
    path.join(nm, '@fontsource/roboto/files', `roboto-latin-${weight}-normal.woff2`),
    path.join(fonts, `roboto-latin-${weight}.woff2`),
  );
}
for (const weight of [400, 500, 700]) {
  copyFile(
    path.join(nm, '@fontsource/jetbrains-mono/files', `jetbrains-mono-latin-${weight}-normal.woff2`),
    path.join(fonts, `jetbrains-mono-latin-${weight}.woff2`),
  );
}
copyFile(
  path.join(nm, 'material-symbols/material-symbols-rounded.woff2'),
  path.join(fonts, 'material-symbols-rounded.woff2'),
);

ensureDir(path.dirname(marker));
fs.writeFileSync(marker, stamp);
console.log('[vendor] done');

