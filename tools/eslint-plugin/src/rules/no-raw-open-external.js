import { nameOf } from '../ast.js';
import { toRepoRelative } from '../paths.js';

// Spec 01 §7: the app opens only web pages and mail outside itself, never files, other apps or scripts, so every link
// goes through the allow-list helper (openExternalUrl, in ALLOWED_PATHS). Reported: any use of Electron's
// shell.openExternal elsewhere, reached through `import { shell } from 'electron'` or the electron module itself.

/** Repository paths (a folder ending in "/" or a file) that may use shell.openExternal, each with its reason. */
export const ALLOWED_PATHS = /** @type {Readonly<Record<string, string>>} */ ({
  'apps/desktop/src/main/open-external.ts':
    'the allow-list helper itself: opens only https: and mailto: links',
});

/** @type {import('eslint').Rule.RuleModule} */
const rule = {
  meta: {
    type: 'problem',
    docs: { description: 'Open external links only through the allow-list helper (spec 01 §7)' },
    schema: [],
    messages: {
      raw: 'Open links with openExternalUrl (apps/desktop/src/main/open-external.ts), which allows only https: and mailto:, not shell.openExternal.',
    },
  },
  create(context) {
    const settings = /** @type {{ suite?: { rootDir?: string } }} */ (context.settings);
    const relative = toRepoRelative(settings.suite?.rootDir ?? context.cwd, context.filename);
    if (relative !== null && Object.keys(ALLOWED_PATHS).some((path) => relative.startsWith(path))) return {};

    /** Local names of Electron's `shell`, and of the electron module itself. */
    const shells = new Set();
    const electrons = new Set();

    return {
      ImportDeclaration(node) {
        if (node.source.value !== 'electron') return;
        if (/** @type {{ importKind?: string }} */ (node).importKind === 'type') return;
        for (const specifier of node.specifiers) {
          if (specifier.type !== 'ImportSpecifier') electrons.add(specifier.local.name);
          else if (nameOf(specifier.imported) === 'shell') shells.add(specifier.local.name);
        }
      },
      MemberExpression(node) {
        const property = nameOf(/** @type {any} */ (node.property));
        if (property !== 'openExternal') return;
        const object = node.object;
        const viaShell = object.type === 'Identifier' && shells.has(object.name);
        const viaElectron =
          object.type === 'MemberExpression' &&
          object.object.type === 'Identifier' &&
          electrons.has(object.object.name) &&
          nameOf(/** @type {any} */ (object.property)) === 'shell';
        if (viaShell || viaElectron) context.report({ node, messageId: 'raw' });
      },
      VariableDeclarator(node) {
        // const { openExternal } = shell;
        if (
          node.id.type !== 'ObjectPattern' ||
          node.init?.type !== 'Identifier' ||
          !shells.has(node.init.name)
        )
          return;
        for (const property of node.id.properties)
          if (property.type === 'Property' && nameOf(/** @type {any} */ (property.key)) === 'openExternal')
            context.report({ node: property, messageId: 'raw' });
      },
    };
  },
};

export default rule;
