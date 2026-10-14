import { readFileSync } from 'node:fs';
import path from 'node:path';

import { deepRelativeAlias, packageDir } from '../paths.js';

/** Vitest calls whose first argument is a module specifier, resolved like an import. */
const VI_MODULE_CALLS = new Set(['mock', 'doMock', 'importActual']);

/**
 * Whether the package `name` declares its `#<name>/*` subpath-import prefix in its package.json.
 * @param {string} rootDir
 * @param {string} name
 */
function declaresPrefix(rootDir, name) {
  try {
    const manifest = JSON.parse(readFileSync(path.join(rootDir, packageDir(name), 'package.json'), 'utf8'));
    return Object.hasOwn(manifest.imports ?? {}, `#${name}/*`);
  } catch {
    return false;
  }
}

/** @type {import('eslint').Rule.RuleModule} */
const rule = {
  meta: {
    type: 'suggestion',
    fixable: 'code',
    docs: {
      description:
        "Import a file two or more folders up in the same package through the package's #<name>/ prefix, not a relative path",
    },
    schema: [],
    messages: {
      deepRelative:
        '"{{source}}" climbs two or more folders; import it as "{{alias}}". Relative imports stay in the same folder or a sibling; deeper ones use the package\'s own prefix.',
      undeclaredPrefix:
        '"{{source}}" climbs two or more folders; import it as "{{alias}}". {{dir}} has no #{{name}}/ prefix yet: add "imports": { "#{{name}}/*": "./src/*" } to {{dir}}/package.json and "#{{name}}/*": ["./{{dir}}/src/*"] to the paths in tsconfig.base.json.',
    },
  },
  create(context) {
    const settings = /** @type {{ suite?: { rootDir?: string } }} */ (context.settings);
    const rootDir = settings.suite?.rootDir ?? context.cwd;
    /** @type {boolean | undefined} read on the first deep import only */
    let declared;

    /** @param {import('estree').Node | null | undefined} node the specifier */
    function check(node) {
      if (node?.type !== 'Literal' || typeof node.value !== 'string') return;
      const source = node.value;
      const found = deepRelativeAlias(rootDir, context.filename, source);
      if (found === null) return;
      const { name, alias } = found;
      declared ??= declaresPrefix(rootDir, name);
      if (!declared) {
        const dir = packageDir(name);
        context.report({ node, messageId: 'undeclaredPrefix', data: { source, alias, name, dir } });
        return;
      }
      const quote = node.raw?.[0] ?? "'";
      context.report({
        node,
        messageId: 'deepRelative',
        data: { source, alias },
        fix: (fixer) => fixer.replaceText(node, `${quote}${alias}${quote}`),
      });
    }

    return {
      ImportDeclaration: (node) => check(node.source),
      ExportAllDeclaration: (node) => check(node.source),
      ExportNamedDeclaration: (node) => check(node.source),
      ImportExpression: (node) => check(node.source),
      CallExpression(node) {
        const { callee } = node;
        if (
          callee.type === 'MemberExpression' &&
          callee.object.type === 'Identifier' &&
          callee.object.name === 'vi' &&
          callee.property.type === 'Identifier' &&
          VI_MODULE_CALLS.has(callee.property.name)
        ) {
          check(/** @type {import('estree').Node | undefined} */ (node.arguments[0]));
        }
      },
      // `typeof import('…')` in a type, from typescript-eslint.
      /** @param {{ source?: import('estree').Literal }} node */
      TSImportType: (node) => check(node.source),
    };
  },
};

export default rule;
