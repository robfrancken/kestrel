// `pnpm ui:check` (runs in CI): fails when an exported shadcn-vue part has no Common* wrapper, when a file
// outside packages/ui-kit/src/common imports packages/ui-kit/src/ui (spec 03 §2.4), when a "@/" import the
// shadcn-vue CLI wrote survived `pnpm ui:add`, or when two families export the same prefixed name.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

import ts from 'typescript';
import { parse as parseSfc } from 'vue/compiler-sfc';

import { prefixedName, readIndex, wrapperName } from './wrap.mjs';

const packageRoot = path.resolve(import.meta.dirname, '..');

/** @param {string} text */
const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * A file's path relative to `root`, with forward slashes, for a problem message.
 * @param {string} file
 * @param {string} root
 */
const label = (file, root) => path.relative(root, file).split(path.sep).join('/');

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
 * The same prefixed name exported by two component families. src/common/index.ts is one
 * `export * from './<family>'` per family, and ESM star-export ambiguity makes a name exported by two of them
 * vanish from @freetable/ui-kit silently instead of failing (spec 03 §2.2).
 * @param {string} root the ui-kit package root
 * @returns {string[]} problems, one line each
 */
export function collidingExports(root) {
  const uiRoot = path.join(root, 'src', 'ui');
  /** @type {Map<string, string>} the family that exports each prefixed name */
  const owners = new Map();
  /** @type {string[]} */
  const problems = [];
  for (const component of readdirSync(uiRoot).sort()) {
    const index = path.join(uiRoot, component, 'index.ts');
    if (!existsSync(index)) continue;
    const { parts, helpers } = readIndex(index);
    const names = [
      ...parts.map((part) => wrapperName(part.name)),
      ...helpers.map((helper) => prefixedName(helper.name, helper.kind)),
    ];
    for (const name of names) {
      const owner = owners.get(name);
      if (owner === undefined) owners.set(name, component);
      else {
        problems.push(
          `src/common/index.ts: ${owner} and ${component} both export ${name}; ` +
            'an ambiguous star export would drop it, so rename one',
        );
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
 * Surviving "@/…" imports under src. The tsconfig alias exists only so the shadcn-vue CLI can find src/ui and
 * src/lib; `pnpm ui:add` rewrites every "@/" import the CLI writes (scripts/relativize.mjs). One left behind
 * still type-checks through that alias while being invisible to the `freetable/boundaries` lint rule and to
 * forbiddenImports() below, so it would defeat spec 03 §2.4 until another package bundles ui-kit.
 * @param {string} root the ui-kit package root
 * @returns {string[]} problems, one line each
 */
export function aliasImports(root) {
  /** @type {string[]} */
  const problems = [];
  for (const file of codeFiles(path.join(root, 'src'))) {
    for (const specifier of importedSpecifiers(file)) {
      if (!specifier.startsWith('@/')) continue;
      problems.push(
        `${label(file, root)}: imports "${specifier}"; the shadcn-vue CLI's "@/" alias must be rewritten ` +
          'to a relative path (run pnpm ui:add)',
      );
    }
  }
  return problems;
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
            problems.push(
              `${label(file, repoRoot)}: imports "${specifier}"; use the Common* wrappers from @freetable/ui-kit`,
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
    ...collidingExports(packageRoot),
    ...aliasImports(packageRoot),
    ...forbiddenImports(path.resolve(packageRoot, '../..'), packageRoot),
  ];
  if (problems.length > 0) {
    console.error(
      `ui:check found ${problems.length} problem(s):\n${problems.map((p) => `  ${p}`).join('\n')}`,
    );
    process.exit(1);
  }
  console.log(
    'ui:check: every shadcn-vue part has a wrapper, no two families export the same name, no "@/" import ' +
      'survived, and only src/common imports src/ui.',
  );
}
