// Fits the shadcn-vue CLI's alias imports in src/ui to the repository's import rule (AGENTS.md, "Imports"): one that
// stays in the same folder or a sibling becomes relative, a deeper one uses the package's #ui-kit/ prefix.
// components.json points the CLI's aliases at #ui-kit/…; its default "@/" alias is handled the same way.
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/**
 * @param {string} file absolute path of the file being rewritten
 * @param {string} source its contents
 * @param {string} srcDir absolute path of the directory the aliases stand for (packages/ui-kit/src)
 */
export function relativize(file, source, srcDir) {
  return source.replace(
    /(\bfrom\s+|\bimport\s+)(["'])(?:@|#ui-kit)\/([^"']+)\2/g,
    (_match, lead, quote, specifier) => {
      let fitted = path.relative(path.dirname(file), path.join(srcDir, specifier)).split(path.sep).join('/');
      if (fitted.startsWith('../../')) fitted = `#ui-kit/${specifier}`;
      else if (!fitted.startsWith('.')) fitted = `./${fitted}`;
      return `${lead}${quote}${fitted}${quote}`;
    },
  );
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
