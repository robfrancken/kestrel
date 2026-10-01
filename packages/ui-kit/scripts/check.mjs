// `pnpm ui:check` (runs in CI): fails when an exported shadcn-vue part has no Common* wrapper, or when a file
// outside packages/ui-kit/src/common imports packages/ui-kit/src/ui (spec 03 §2.4).
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

import ts from 'typescript';
import { parse as parseSfc } from 'vue/compiler-sfc';

import { prefixedName, readIndex, wrapperName } from './wrap.mjs';

const packageRoot = path.resolve(import.meta.dirname, '..');

/** @param {string} text */
const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Parts without a wrapper, and helpers without a prefixed re-export.
 * @param {string} root the ui-kit package root
 * @returns {string[]} problems, one line each
 */
export function missingWrappers(root) {
  const uiRoot = path.join(root, 'src', 'ui');
  /** @type {string[]} */
  const problems = [];
  for (const component of readdirSync(uiRoot).sort()) {
    const index = path.join(uiRoot, component, 'index.ts');
    if (!existsSync(index)) continue;
    const commonDir = path.join(root, 'src', 'common', component);
    const commonIndexPath = path.join(commonDir, 'index.ts');
    const commonIndex = existsSync(commonIndexPath) ? readFileSync(commonIndexPath, 'utf8') : '';
    const { parts, helpers } = readIndex(index);
    for (const part of parts) {
      const wrapper = wrapperName(part.name);
      const hasFile = ['.vue', '.ts'].some((extension) =>
        existsSync(path.join(commonDir, `${wrapper}${extension}`)),
      );
      if (!hasFile || !new RegExp(`\\bas ${escape(wrapper)}\\b`).test(commonIndex)) {
        problems.push(`src/ui/${component}: part ${part.name} has no wrapper ${wrapper} (run pnpm ui:wrap)`);
      }
    }
    for (const helper of helpers) {
      const name = prefixedName(helper.name, helper.kind);
      if (!new RegExp(`\\bas ${escape(name)}\\b`).test(commonIndex)) {
        problems.push(`src/ui/${component}: ${helper.name} is not re-exported as ${name} (run pnpm ui:wrap)`);
      }
    }
  }
  return problems;
}

/**
 * Module specifiers a file really imports (import/export statements, dynamic import(), require()), never text
 * that merely looks like an import inside a string.
 * @param {string} file
 */
export function importedSpecifiers(file) {
  const source = readFileSync(file, 'utf8');
  const code = file.endsWith('.vue')
    ? (() => {
        const { descriptor } = parseSfc(source, { filename: file });
        return `${descriptor.script?.content ?? ''}\n${descriptor.scriptSetup?.content ?? ''}`;
      })()
    : source;
  return ts.preProcessFile(code, true, true).importedFiles.map((imported) => imported.fileName);
}

/** @param {string} dir */
function* codeFiles(dir) {
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'out' || name === 'dist') continue;
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) yield* codeFiles(full);
    else if (/\.(vue|[cm]?[jt]s)$/.test(name)) yield full;
  }
}

/**
 * Files outside src/common (and src/ui itself) that import src/ui, in any workspace package or app.
 * @param {string} repoRoot
 * @param {string} uiKitRoot
 * @returns {string[]} problems, one line each
 */
export function forbiddenImports(repoRoot, uiKitRoot) {
  const uiDir = path.join(uiKitRoot, 'src', 'ui');
  const allowed = [uiDir, path.join(uiKitRoot, 'src', 'common')];
  const roots = ['packages', 'apps'].flatMap((group) => {
    const base = path.join(repoRoot, group);
    return existsSync(base) ? readdirSync(base).map((name) => path.join(base, name)) : [];
  });
  /** @type {string[]} */
  const problems = [];
  for (const packageDir of roots) {
    for (const top of ['src', 'test', 'scripts']) {
      for (const file of codeFiles(path.join(packageDir, top))) {
        if (allowed.some((dir) => file.startsWith(dir + path.sep))) continue;
        for (const specifier of importedSpecifiers(file)) {
          const resolved = path.resolve(path.dirname(file), specifier);
          const intoUi = specifier.startsWith('.')
            ? resolved === uiDir || resolved.startsWith(uiDir + path.sep)
            : /^@freetable\/ui-kit\/ui(\/|$)/.test(specifier);
          if (intoUi) {
            const relative = path.relative(repoRoot, file).split(path.sep).join('/');
            problems.push(
              `${relative}: imports "${specifier}"; use the Common* wrappers from @freetable/ui-kit`,
            );
          }
        }
      }
    }
  }
  return problems;
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  const problems = [
    ...missingWrappers(packageRoot),
    ...forbiddenImports(path.resolve(packageRoot, '../..'), packageRoot),
  ];
  if (problems.length > 0) {
    console.error(
      `ui:check found ${problems.length} problem(s):\n${problems.map((p) => `  ${p}`).join('\n')}`,
    );
    process.exit(1);
  }
  console.log('ui:check: every shadcn-vue part has a wrapper, and only src/common imports src/ui.');
}
