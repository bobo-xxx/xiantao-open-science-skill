'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const entries = [
  'package.json',
  'package-lock.json',
  'README.md',
  'GLOSSARY.md',
  '.gitignore',
  'docs',
  'skills',
  'scripts',
  'tests',
];

for (const entry of entries) {
  if (!fs.existsSync(path.join(root, entry))) {
    throw new Error(`Package input is missing: ${entry}`);
  }
}

const outputDirectory = path.join(root, 'dist');
fs.mkdirSync(outputDirectory, { recursive: true });
const output = path.join(outputDirectory, 'xiantao-open-science-prototype.zip');
const result = spawnSync('tar.exe', ['-a', '-c', '-f', output, ...entries], {
  cwd: root,
  encoding: 'utf8',
  windowsHide: true,
});

if (result.error) throw result.error;
if (result.status !== 0) {
  throw new Error(`Packaging failed: ${result.stderr.trim()}`);
}

console.log(JSON.stringify({
  output,
  bytes: fs.statSync(output).size,
  includes: entries,
}, null, 2));
