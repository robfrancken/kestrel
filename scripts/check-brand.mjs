#!/usr/bin/env node
// Fails when a tracked file names the product or an applet outside packages/brand/brand.json (suite foundation design §3.2).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { findBrandMentions } from './brand.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const brand = JSON.parse(readFileSync(path.join(root, 'packages/brand/brand.json'), 'utf8'));
const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], {
  cwd: root,
  encoding: 'utf8',
  maxBuffer: 64 * 1024 * 1024,
})
  .split('\0')
  .filter(Boolean);

/** @param {string} file */
function read(file) {
  let buffer;
  try {
    buffer = readFileSync(path.join(root, file));
  } catch {
    return null; // deleted in the working tree but still in the index
  }
  return buffer.includes(0) ? null : buffer.toString('utf8');
}

const mentions = findBrandMentions({ files, read, brand });
if (mentions.length > 0) {
  console.error(
    `Product and applet names belong only in packages/brand/brand.json. Write {brand} or {applet.<id>} in text, use @suite/brand in code:`,
  );
  for (const { file, line, text } of mentions) console.error(`  ${file}${line ? `:${line}` : ''}  ${text}`);
  process.exit(1);
}
console.log('No hard-coded product or applet name found.');
