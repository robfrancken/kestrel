import { builtinModules } from 'node:module';
import path from 'node:path';

import { classify, isTestFile, packageName, resolveAlias, toRepoRelative } from '../paths.js';
import {
  ALLOWED_DEPENDENCIES,
  BROWSER_SAFE,
  CONTRACTS_EXTERNALS,
  IMPORTABLE_ANYWHERE,
  RESTRICTED_BUILTINS,
  TEST_ONLY,
  UI_KIT_NODE_ENTRY,
  UI_KIT_THEMES_ONLY,
  DRIVER_SQLITE_FAMILY_ENTRY,
  DRIVER_SQLITE_FAMILY_ONLY,
} from '../policy.js';

const BUILTINS = new Set(builtinModules);

/**
 * @typedef {{ kind: 'electron' } | { kind: 'builtin' } | { kind: 'relative' }
 *   | { kind: 'alias', name: string, path: string }
 *   | { kind: 'workspace', name: string, subpath: string } | { kind: 'external', name: string }} Target
 */

/**
 * @param {string} source import specifier
 * @returns {Target}
 */
function describeSource(source) {
  if (source === 'electron' || source.startsWith('electron/')) return { kind: 'electron' };
  if (source.startsWith('node:') || BUILTINS.has(source.split('/')[0] ?? '')) return { kind: 'builtin' };
  const workspace = /^@suite\/([^/]+)(\/.*)?$/.exec(source);
  if (workspace) return { kind: 'workspace', name: workspace[1] ?? '', subpath: workspace[2] ?? '' };
  if (source.startsWith('.')) return { kind: 'relative' };
  const alias = resolveAlias(source);
  if (alias) return { kind: 'alias', ...alias };
  const name = source.startsWith('@')
    ? source.split('/').slice(0, 2).join('/')
    : (source.split('/')[0] ?? source);
  return { kind: 'external', name };
}

/**
 * The names an import or re-export takes from its module, or null when it takes the whole module (a namespace or
 * default import, `export *`, a dynamic import).
 * @param {import('estree').Node} node
 * @returns {string[] | null}
 */
function takenNames(node) {
  const name = (/** @type {import('estree').Identifier | import('estree').Literal} */ id) =>
    id.type === 'Identifier' ? id.name : String(id.value);
  switch (node.type) {
    case 'ImportDeclaration':
      if (node.specifiers.some((s) => s.type !== 'ImportSpecifier')) return null;
      return node.specifiers.map((s) => (s.type === 'ImportSpecifier' ? name(s.imported) : ''));
    case 'ExportNamedDeclaration':
      return node.specifiers.map((s) => name(s.local));
    default:
      return null;
  }
}

/** @type {import('eslint').Rule.RuleModule} */
const rule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Enforce package and feature boundaries (spec 01-architecture.md §3.1, 03-ui-conventions.md §2.1 and §5)',
    },
    schema: [],
    messages: {
      notAllowed: '@suite/{{from}} may not import @suite/{{to}} (spec 01-architecture.md §3.1).',
      unknownPackage:
        'packages/{{name}} is not in the boundary policy. Add it to tools/eslint-plugin/src/policy.js (spec 01 §3.1).',
      desktopImport: 'Nothing imports apps/desktop (spec 01-architecture.md §3.1).',
      deepImport: 'Import @suite/{{to}} through its public entry point, not "{{source}}".',
      uiKitInternal:
        'Use the Common* wrappers from @suite/ui-kit; never import shadcn-vue components directly (spec 03 §2.1).',
      relativeCrossPackage: 'Import other workspace packages by name (@suite/...), not by relative path.',
      foreignAlias:
        '"{{source}}" uses another package\'s prefix. A package imports its own files as #{{own}}/… and other packages by name (@suite/<name>).',
      appletIsolation:
        'Applets never import each other ({{from}} → {{to}}). Use command ids, shell services or core data (spec 01 §3.3).',
      importsApplet:
        'Code outside src/applets/ never imports an applet ({{to}}); applets register themselves through discovery (spec 01 §3.3).',
      featureIsolation:
        'Features never import each other ({{from}} → {{to}}). Use command ids, shell services or core data (spec 03 §5).',
      shellImportsFeature:
        'The app shell must not import features; features register themselves with defineFeature() (spec 03 §5).',
      nodeBuiltin:
        '@suite/{{from}} runs in a browser or the renderer and may not import Node built-ins ("{{source}}").',
      bannedBuiltin: '@suite/{{from}} may not import "{{source}}" (tools/eslint-plugin/src/policy.js).',
      bannedBuiltinApi:
        '@suite/{{from}} may not use {{name}} from "{{source}}": it writes or changes files (tools/eslint-plugin/src/policy.js).',
      wholeBuiltin:
        '@suite/{{from}} imports "{{source}}" by name only, so the lint can see it uses no write API (tools/eslint-plugin/src/policy.js).',
      electronImport: 'Only apps/desktop may import electron.',
      contractsExternal: '@suite/contracts may only depend on zod (spec 01 §3.1), not "{{source}}".',
      testOnly: '@suite/{{to}} is test tooling; import it only from test files.',
      uiKitThemesOnly:
        '@suite/{{from}} may import @suite/ui-kit only as @suite/ui-kit/themes, the entry without Vue or the DOM (theming design §10).',
      sqliteFamilyOnly:
        '@suite/{{from}} may import @suite/driver-sqlite only as @suite/driver-sqlite/family, its engine-agnostic modules (WP 5.7).',
    },
  },
  create(context) {
    const settings = /** @type {{ suite?: { rootDir?: string } }} */ (context.settings);
    const rootDir = settings.suite?.rootDir ?? context.cwd;
    const relative = toRepoRelative(rootDir, context.filename);
    if (relative === null) return {};
    const own = classify(relative);
    if (own.kind === 'other') return {};
    const ownName = own.kind === 'desktop' ? 'desktop' : own.name;
    const ownArea = own.kind === 'package' ? own.area : 'desktop';
    const allowed = ALLOWED_DEPENDENCIES[ownName];
    const test = isTestFile(relative);

    /**
     * The checks for an import of a file in this repository, by its repository-relative path: a relative import or
     * one through the package's #<name>/ prefix.
     * @param {import('estree').Node} node
     * @param {string | null} resolved
     */
    function checkFile(node, resolved) {
      if (resolved === null) return;
      const element = classify(resolved);
      const targetName = packageName(element);
      if (targetName !== null && targetName !== ownName) {
        context.report({ node, messageId: 'relativeCrossPackage' });
        return;
      }
      if (element.kind !== 'package') return;
      const ownApplet = own.kind === 'package' ? own.applet : undefined;
      if (element.applet !== undefined && element.applet !== ownApplet) {
        if (ownApplet !== undefined) {
          context.report({
            node,
            messageId: 'appletIsolation',
            data: { from: ownApplet, to: element.applet },
          });
          return;
        }
        // contracts aggregates applet catalogs; tests may import what they test.
        if (ownName !== 'contracts' && !test) {
          context.report({ node, messageId: 'importsApplet', data: { to: element.applet } });
          return;
        }
      }
      if (
        ownName === 'ui-kit' &&
        element.area === 'ui' &&
        ownArea !== 'ui' &&
        ownArea !== 'common' &&
        !test
      ) {
        context.report({ node, messageId: 'uiKitInternal' });
      } else if (ownName === 'app' && element.area.startsWith('feature:')) {
        if (ownArea === 'shell') {
          context.report({ node, messageId: 'shellImportsFeature' });
        } else if (ownArea.startsWith('feature:') && ownArea !== element.area) {
          context.report({
            node,
            messageId: 'featureIsolation',
            data: { from: ownArea.slice('feature:'.length), to: element.area.slice('feature:'.length) },
          });
        }
      }
    }

    /**
     * @param {import('estree').Node} node
     * @param {string} source
     */
    function check(node, source) {
      if (!allowed) {
        context.report({ node, messageId: 'unknownPackage', data: { name: ownName } });
        return;
      }
      const target = describeSource(source);
      switch (target.kind) {
        case 'electron':
          if (ownName !== 'desktop') context.report({ node, messageId: 'electronImport' });
          return;
        case 'builtin': {
          if (test) return;
          if (BROWSER_SAFE.has(ownName)) {
            context.report({ node, messageId: 'nodeBuiltin', data: { from: ownName, source } });
            return;
          }
          const banned = RESTRICTED_BUILTINS[ownName]?.[source.replace(/^node:/, '')];
          if (banned === undefined) return;
          const data = { from: ownName, source };
          if (banned === true) {
            context.report({ node, messageId: 'bannedBuiltin', data });
            return;
          }
          const names = takenNames(node);
          if (names === null) context.report({ node, messageId: 'wholeBuiltin', data });
          else
            for (const name of names.filter((taken) => banned.includes(taken)))
              context.report({ node, messageId: 'bannedBuiltinApi', data: { ...data, name } });
          return;
        }
        case 'workspace': {
          const to = target.name;
          if (
            to === 'ui-kit' &&
            /^\/ui(\/|$)/.test(target.subpath) &&
            ownArea !== 'ui' &&
            ownArea !== 'common'
          ) {
            context.report({ node, messageId: 'uiKitInternal' });
            return;
          }
          if (to === ownName) return;
          if (to === 'ui-kit' && UI_KIT_THEMES_ONLY.has(ownName) && target.subpath !== UI_KIT_NODE_ENTRY) {
            context.report({ node, messageId: 'uiKitThemesOnly', data: { from: ownName } });
            return;
          }
          if (
            to === 'driver-sqlite' &&
            DRIVER_SQLITE_FAMILY_ONLY.has(ownName) &&
            target.subpath !== DRIVER_SQLITE_FAMILY_ENTRY
          ) {
            context.report({ node, messageId: 'sqliteFamilyOnly', data: { from: ownName } });
            return;
          }
          if (to === 'desktop') {
            context.report({ node, messageId: 'desktopImport' });
          } else if (target.subpath.startsWith('/src')) {
            context.report({ node, messageId: 'deepImport', data: { to, source } });
          } else if (allowed.includes(to) || IMPORTABLE_ANYWHERE.has(to)) {
            return;
          } else if (TEST_ONLY.has(to)) {
            if (!test) context.report({ node, messageId: 'testOnly', data: { to } });
          } else {
            context.report({ node, messageId: 'notAllowed', data: { from: ownName, to } });
          }
          return;
        }
        case 'relative':
          checkFile(node, toRepoRelative(rootDir, path.resolve(path.dirname(context.filename), source)));
          return;
        case 'alias':
          // Subpath imports resolve against the importing file's own package.json, so #<name>/ is always this
          // package's prefix; it is checked like the relative import of the file it maps to.
          if (target.name === ownName) checkFile(node, target.path);
          else context.report({ node, messageId: 'foreignAlias', data: { source, own: ownName } });
          return;
        case 'external':
          if (ownName === 'contracts' && !test && !CONTRACTS_EXTERNALS.has(target.name)) {
            context.report({ node, messageId: 'contractsExternal', data: { source } });
          }
          return;
      }
    }

    return {
      ImportDeclaration(node) {
        check(node, String(node.source.value));
      },
      ExportAllDeclaration(node) {
        check(node, String(node.source.value));
      },
      ExportNamedDeclaration(node) {
        if (node.source) check(node, String(node.source.value));
      },
      ImportExpression(node) {
        if (node.source.type === 'Literal' && typeof node.source.value === 'string')
          check(node, node.source.value);
      },
    };
  },
};

export default rule;
