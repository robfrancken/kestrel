// Rewrites the shadcn-vue CLI's "@/…" imports in src/ui to relative paths, so packages that compile ui-kit's
// source (the app, grid, sql-editor, their tests) need no "@" alias of their own.
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/**
 * @param {string} file absolute path of the file being rewritten
 * @param {string} source its contents
 * @param {string} srcDir absolute path of the directory "@/" stands for (packages/ui-kit/src)
 */
export function relativize(file, source, srcDir) {
  return source.replace(/(\bfrom\s+|\bimport\s+)(["'])@\/([^"']+)\2/g, (_match, lead, quote, specifier) => {
    let relative = path.relative(path.dirname(file), path.join(srcDir, specifier)).split(path.sep).join('/');
    if (!relative.startsWith('.')) relative = `./${relative}`;
    return `${lead}${quote}${relative}${quote}`;
  });
}

/** @param {string} dir */
function* sourceFiles(dir) {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) yield* sourceFiles(full);
    else if (/\.(vue|ts)$/.test(name)) yield full;
  }
}

/**
 * Rewrites every .vue and .ts file under `dir`. Returns how many files changed.
 * @param {string} dir
 * @param {string} srcDir
 */
export function relativizeTree(dir, srcDir) {
  let changed = 0;
  for (const file of sourceFiles(dir)) {
    const before = readFileSync(file, 'utf8');
    const after = relativize(file, before, srcDir);
    if (after !== before) {
      writeFileSync(file, after);
      changed += 1;
    }
  }
  return changed;
}
