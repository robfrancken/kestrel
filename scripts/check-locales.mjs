#!/usr/bin/env node
// pnpm locales:check (WP 5.22 §3.6): checks every translation file, locales/<lang>.json, against the en.json beside
// it, and English's own messages. Fails on an error; prints warnings. --fix removes keys English doesn't have and
// empty messages; --report prints how much of English each language translates, and what each folder lacks.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { isSafetyKey } from './locale-messages.mjs';
import { checkFolder, completeness, fixes, localeFolders } from './locales.mjs';

const USAGE = 'Usage: pnpm locales:check [--fix] [--report]';
const args = process.argv.slice(2);
const unknown = args.find((arg) => arg !== '--fix' && arg !== '--report');
if (unknown !== undefined) {
  console.error(`Unknown option ${unknown}.\n${USAGE}`);
  process.exit(2);
}

// The checkout this runs in, so the command checks the repository it is run from.
const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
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
  try {
    return readFileSync(path.join(root, file), 'utf8');
  } catch {
    return null; // deleted in the working tree but still in the index
  }
}

let folders = localeFolders(files, read);
if (args.includes('--fix')) {
  for (const { file, text } of fixes(folders)) {
    writeFileSync(path.join(root, file), text);
    console.log(`Fixed ${file}`);
  }
  folders = localeFolders(files, read);
}

const findings = folders.flatMap((folder) => checkFolder({ ...folder, brand }));
for (const { level, file, key, rule, message } of findings) {
  (level === 'error' ? console.error : console.log)(
    `${level.padEnd(7)}  ${file}  ${key || '(file)'}  ${rule}: ${message}`,
  );
}

if (args.includes('--report')) {
  const rows = completeness(folders, brand);
  const percent = (/** @type {number} */ part, /** @type {number} */ whole) =>
    `${whole === 0 ? 100 : Math.floor((100 * part) / whole)}%`;
  console.log(
    rows.length === 0
      ? 'No translations yet.'
      : 'Usable translations per language (English shows for the rest):',
  );
  for (const row of rows) {
    console.log(
      `  ${row.language}  ${percent(row.usable, row.total)} of ${row.total} strings, safety keys ${percent(row.safetyUsable, row.safetyTotal)} of ${row.safetyTotal}`,
    );
  }
  if (rows.some((row) => row.missing.length > 0)) console.log('Missing or unusable, per folder:');
  for (const row of rows) {
    for (const { folder, keys } of row.missing) {
      const safety = keys.filter(isSafetyKey);
      console.log(
        `  ${folder}  ${row.language}  ${keys.length} missing${safety.length > 0 ? `, safety keys: ${safety.join(', ')}` : ''}`,
      );
    }
  }
}

const errors = findings.filter((finding) => finding.level === 'error').length;
if (errors > 0) {
  console.error(
    `${errors} error${errors === 1 ? '' : 's'} in the locale files. A translation is fixed in Weblate, never in the repository.`,
  );
  process.exit(1);
}
const translations = folders.reduce((sum, folder) => sum + folder.translations.length, 0);
console.log(`Checked ${folders.length} locale folders and ${translations} translation files: no errors.`);
