import { toRepoRelative } from '../paths.js';

// Suite principles §3.3: every outbound connection goes through the egress gate (@suite/egress), so shipped code
// never opens one itself. Reported: value imports of Node's networking modules and undici (import, export … from,
// require(), import()), Electron's `net`, and the browser's networking globals unless a local binding shadows them.
// Type-only imports are fine, and so are the pure helpers in ALLOWED_NAMED.

/** Node's networking modules, with or without `node:`, and undici with any subpath. */
const BANNED_MODULE = /^(?:node:)?(net|tls|http|https|http2|dgram)$|^(undici)(?:\/.*)?$/;

/** Networking globals, also reached as globalThis.<name>, window.<name> or self.<name>. */
const GLOBALS = new Set(['fetch', 'WebSocket', 'EventSource', 'XMLHttpRequest']);
const GLOBAL_OBJECTS = new Set(['globalThis', 'window', 'self']);

/** Named imports that open nothing, per module (without `node:`), each with its reason. Adding one needs a reason too. */
export const ALLOWED_NAMED = /** @type {Readonly<Record<string, Readonly<Record<string, string>>>>} */ ({
  net: {
    isIP: 'pure: classifies a string as an IP address',
    isIPv4: 'pure: classifies a string as an IPv4 address',
    isIPv6: 'pure: classifies a string as an IPv6 address',
  },
  tls: {
    checkServerIdentity: "certificate check, no I/O (driver-mysql's hostname verification)",
  },
});

/** Repository paths (a folder ending in "/" or a file) that may open connections, each with its reason. */
export const ALLOWED_PATHS = /** @type {Readonly<Record<string, string>>} */ ({
  'packages/egress/src/': 'the egress gate itself (suite principles §3.2)',
  'packages/driver-api/src/conformance/':
    'test tooling: the conformance suite runs only under Vitest and spies on real sockets (§3.3 exempts tests)',
});

/**
 * The module a static source names, or null.
 * @param {import('estree').Node | null | undefined} node
 */
function literalSource(node) {
  if (!node) return null;
  if (node.type === 'Literal' && typeof node.value === 'string') return node.value;
  if (node.type === 'TemplateLiteral' && node.expressions.length === 0)
    return node.quasis[0]?.value.cooked ?? null;
  return null;
}

/**
 * The banned module's bare name ('net', 'undici'), or null.
 * @param {string | null} source
 */
function bannedName(source) {
  const match = source === null ? null : BANNED_MODULE.exec(source);
  return match ? (match[1] ?? match[2] ?? null) : null;
}

/** @param {{ type: string, name?: string, value?: unknown }} node */
const nameOf = (node) =>
  node.type === 'Identifier' ? node.name : typeof node.value === 'string' ? node.value : undefined;

/** @type {import('eslint').Rule.RuleModule} */
const rule = {
  meta: {
    type: 'problem',
    docs: { description: 'Ban raw networking outside @suite/egress (suite principles §3.3)' },
    schema: [],
    messages: { raw: 'Open connections through @suite/egress (suite principles §3.3), not {{what}}.' },
  },
  create(context) {
    const settings = /** @type {{ suite?: { rootDir?: string } }} */ (context.settings);
    const relative = toRepoRelative(settings.suite?.rootDir ?? context.cwd, context.filename);
    if (relative === null || Object.keys(ALLOWED_PATHS).some((path) => relative.startsWith(path))) return {};

    /**
     * @param {import('estree').Node} node
     * @param {string} what
     */
    const report = (node, what) => context.report({ node, messageId: 'raw', data: { what } });
    /**
     * @param {import('estree').Node} node
     * @param {string} source
     */
    const reportModule = (node, source) => report(node, `a value import of '${source}'`);
    /** Bindings of the electron module itself (default or namespace imports), whose `.net` is reported. */
    const electronBindings = new Set();

    return {
      ImportDeclaration(node) {
        const source = String(node.source.value);
        const typed = /** @type {{ importKind?: string }} */ (node);
        if (typed.importKind === 'type') return;
        if (source === 'electron') {
          for (const specifier of node.specifiers) {
            if (specifier.type === 'ImportSpecifier') {
              const kind = /** @type {{ importKind?: string }} */ (specifier).importKind;
              if (kind !== 'type' && nameOf(specifier.imported) === 'net')
                report(specifier, "Electron's net");
            } else {
              electronBindings.add(specifier.local.name);
            }
          }
          return;
        }
        const name = bannedName(source);
        if (name === null) return;
        const allowed = ALLOWED_NAMED[name] ?? {};
        const values = node.specifiers.filter(
          (specifier) =>
            /** @type {{ importKind?: string }} */ (specifier).importKind !== 'type' &&
            !(
              specifier.type === 'ImportSpecifier' && Object.hasOwn(allowed, nameOf(specifier.imported) ?? '')
            ),
        );
        // A side-effect import (no specifiers) loads the module too.
        if (values.length > 0 || node.specifiers.length === 0) reportModule(node, source);
      },
      ExportNamedDeclaration(node) {
        const source = literalSource(node.source);
        if (/** @type {{ exportKind?: string }} */ (node).exportKind === 'type') return;
        if (bannedName(source) !== null) reportModule(node, String(source));
      },
      ExportAllDeclaration(node) {
        const source = literalSource(node.source);
        if (/** @type {{ exportKind?: string }} */ (node).exportKind === 'type') return;
        if (bannedName(source) !== null) reportModule(node, String(source));
      },
      ImportExpression(node) {
        const source = literalSource(node.source);
        if (bannedName(source) !== null) reportModule(node, String(source));
      },
      CallExpression(node) {
        if (node.callee.type !== 'Identifier' || node.callee.name !== 'require') return;
        const source = literalSource(/** @type {import('estree').Node} */ (node.arguments[0]));
        if (bannedName(source) !== null) reportModule(node, String(source));
      },
      /** @param {any} node TSImportEqualsDeclaration: `import net = require('node:net')`. */
      TSImportEqualsDeclaration(node) {
        if (node.importKind === 'type' || node.moduleReference?.type !== 'TSExternalModuleReference') return;
        const source = literalSource(node.moduleReference.expression);
        if (bannedName(source) !== null) reportModule(node, String(source));
      },
      MemberExpression(node) {
        const property = node.computed ? nameOf(/** @type {any} */ (node.property)) : nameOf(node.property);
        if (property === undefined || node.object.type === 'Super') return;
        const object = node.object;
        if (object.type === 'Identifier' && GLOBAL_OBJECTS.has(object.name) && GLOBALS.has(property)) {
          report(node, `global ${property}`);
        } else if (property === 'sendBeacon') {
          const holder =
            object.type === 'Identifier'
              ? object.name
              : object.type === 'MemberExpression'
                ? nameOf(object.property)
                : undefined;
          if (holder === 'navigator') report(node, 'navigator.sendBeacon');
        } else if (property === 'net' && object.type === 'Identifier' && electronBindings.has(object.name)) {
          report(node, "Electron's net");
        }
      },
      'Program:exit'(node) {
        const scope = context.sourceCode.getScope(node);
        // A global's references resolve to the global scope's variable (when it's declared as a global) or nowhere.
        /** @type {import('eslint').Scope.Reference[]} */
        const references = [
          ...scope.through,
          ...scope.variables
            .filter((variable) => variable.defs.length === 0)
            .flatMap((variable) => variable.references),
        ];
        const seen = new Set();
        for (const reference of references) {
          const { identifier } = reference;
          if (!GLOBALS.has(identifier.name) || seen.has(identifier)) continue;
          // typescript-eslint marks references in type positions (`let socket: WebSocket`).
          if (/** @type {{ isValueReference?: boolean }} */ (reference).isValueReference === false) continue;
          seen.add(identifier);
          // A global's reference is a plain Identifier (a JSXIdentifier never names one).
          report(/** @type {import('estree').Identifier} */ (identifier), `global ${identifier.name}`);
        }
      },
    };
  },
};

export default rule;
