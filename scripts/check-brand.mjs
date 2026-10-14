#!/usr/bin/env node
// Fails when a tracked file names the product or an applet outside packages/brand/brand.json (suite foundation design §3.2),
// or when a reader-facing file (BRAND_READER_FILES) still holds a placeholder or no longer names the current product.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { findBrandMentions, findReaderFileProblems } from './brand.mjs';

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

/** @param {{ file: string, line: number, text: string }[]} found */
const list = (found) => {
  for (const { file, line, text } of found) console.error(`  ${file}${line ? `:${line}` : ''}  ${text}`);
};

const mentions = findBrandMentions({ files, read, brand });
if (mentions.length > 0) {
  console.error(
    `Product and applet names belong only in packages/brand/brand.json. Write {brand} or {applet.<id>} in text, use @suite/brand in code:`,
  );
  list(mentions);
}
const readerProblems = findReaderFileProblems({ read, brand });
if (readerProblems.length > 0) {
  console.error(
    `The reader-facing files (BRAND_READER_FILES in scripts/brand.mjs) use the real names: run pnpm brand:rename after changing packages/brand/brand.json (with --from <the old brand.json> if that change is already committed):`,
  );
  list(readerProblems);
}
if (mentions.length > 0 || readerProblems.length > 0) process.exit(1);
console.log('No hard-coded product or applet name found, and the reader-facing files use the current names.');
