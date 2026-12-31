#!/usr/bin/env node
/** Syntax-checks every first-party JavaScript module without executing it. */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const scriptsDir = path.join(root, 'src', 'scripts');
const files = [];

function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (entry.name.endsWith('.js')) files.push(full);
  }
}

walk(scriptsDir);
let failed = 0;
for (const file of files) {
  const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
  if (result.status !== 0) {
    failed++;
    console.error(`\n✖ ${path.relative(root, file)}\n${result.stderr}`);
  }
}
console.log(`Checked ${files.length} JavaScript modules — ${failed === 0 ? 'all valid' : `${failed} failed`}`);
process.exit(failed === 0 ? 0 : 1);
