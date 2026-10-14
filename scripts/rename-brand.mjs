#!/usr/bin/env node
// `pnpm brand:rename [--dry-run] [--from <old brand.json>]`: rewrites the reader-facing files (BRAND_READER_FILES in
// scripts/brand.mjs) from the names in the committed packages/brand/brand.json, or in `--from`, to the ones in the
// working tree's, and fills any placeholder left in them. It prints each line it changes, then formats the files it
// writes with Prettier, since a new name can change a Markdown table's column widths.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { format, getFileInfo, resolveConfig } from 'prettier';

import { parseBrand } from '../packages/brand/src/index.ts';
import { BRAND_READER_FILES, changedLines, renameBrand } from './brand.mjs';

const USAGE = 'Usage: pnpm brand:rename [--dry-run] [--from <old brand.json>]';
const BRAND_FILE = 'packages/brand/brand.json';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** @param {string} message */
function fail(message, code = 1) {
  console.error(message);
  process.exit(code);
}

/** @param {unknown} error */
const messageOf = (error) => (error instanceof Error ? error.message : String(error));

let options;
try {
  options = parseArgs({ options: { 'dry-run': { type: 'boolean' }, from: { type: 'string' } } }).values;
} catch (error) {
  fail(`${messageOf(error)}\n${USAGE}`, 2);
}
const dryRun = options['dry-run'] === true;

/**
 * @param {string} label where the brand came from, for error messages
 * @param {() => string} readText
 */
function loadBrand(label, readText) {
  try {
    return parseBrand(JSON.parse(readText()));
  } catch (error) {
    return fail(`Could not read the brand from ${label}: ${messageOf(error)}`);
  }
}

const from = options.from
  ? loadBrand(options.from, () => readFileSync(options.from, 'utf8'))
  : loadBrand(`HEAD:${BRAND_FILE} (pass --from <old brand.json> to read it elsewhere)`, () =>
      execFileSync('git', ['show', `HEAD:${BRAND_FILE}`], { cwd: root, encoding: 'utf8', stdio: 'pipe' }),
    );
const to = loadBrand(BRAND_FILE, () => readFileSync(path.join(root, BRAND_FILE), 'utf8'));

/**
 * The text as `pnpm format` would write it, or unchanged for a file Prettier ignores.
 * @param {string} target absolute path
 * @param {string} text
 */
async function prettierFormat(target, text) {
  const info = await getFileInfo(target, { ignorePath: path.join(root, '.prettierignore') });
  if (info.ignored || !info.inferredParser) return text;
  return format(text, { ...(await resolveConfig(target)), filepath: target });
}

let rewritten = 0;
for (const file of BRAND_READER_FILES) {
  const target = path.join(root, file);
  let before;
  let after;
  try {
    before = readFileSync(target, 'utf8');
    after = renameBrand(before, from, to);
  } catch (error) {
    console.error(`${file}: ${messageOf(error)}`);
    process.exitCode = 1;
    continue;
  }
  if (after === before) continue;
  rewritten += 1;
  for (const change of changedLines(before, after)) {
    console.log(`${file}:${change.line}\n  - ${change.before.trim()}\n  + ${change.after.trim()}`);
  }
  if (!dryRun) writeFileSync(target, await prettierFormat(target, after));
}

const files = `${rewritten} ${rewritten === 1 ? 'file' : 'files'}`;
if (rewritten > 0) console.log(dryRun ? `Would rewrite ${files}.` : `Rewrote ${files}.`);
else if (options.from || JSON.stringify(from) !== JSON.stringify(to)) console.log('Nothing to rename.');
else {
  console.log(
    `Nothing to rename: ${BRAND_FILE} matches HEAD. If you already committed the change, pass --from <the old brand.json>.`,
  );
}
