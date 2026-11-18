// `pnpm ui:wrap`: generates a Common* wrapper, and one smoke test per component family, for every part that
// src/ui/<component>/index.ts exports (spec 03 §2). A wrapper whose header has a line "// customized" is never
// overwritten.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import * as prettier from 'prettier';
import ts from 'typescript';
import { parse as parseSfc } from 'vue/compiler-sfc';

import { WRAPPER_DEFAULTS } from './defaults.mjs';

const packageRoot = path.resolve(import.meta.dirname, '..');

export const CUSTOMIZED_MARKER = '// customized';

/** Parts whose wrapper name differs from the exported name: spec 03 §1 calls the toaster CommonSonner. */
const RENAMES = /** @type {Readonly<Record<string, string>>} */ ({ Toaster: 'Sonner' });

/**
 * @typedef {{ name: string, file: string | null, from: string | null, imported: string }} Part
 *   `file` is the shadcn SFC; `from` is the library a part is re-exported from (reka-ui, vee-validate…).
 * @typedef {{ name: string, kind: 'value' | 'type', from: string | null }} Helper
 *   A non-component export. `from` is null when it is declared in index.ts itself.
 * @typedef {{
 *   generic: string | null, hasProps: boolean, hasEmits: boolean, hasExpose: boolean,
 *   propsType: string | null, emitsType: string | null, slotsType: string | null, slotNames: string[] | null,
 *   imports: string[], localTypes: string[]
 * }} SfcInfo
 * @typedef {{ props?: Readonly<Record<string, string>>, class?: string }} WrapperDefaults
 */

/** @param {string} partName */
export function wrapperName(partName) {
  return `Common${RENAMES[partName] ?? partName}`;
}

/**
 * The prefixed name of a non-component export (spec 03 §2.2): buttonVariants → commonButtonVariants,
 * useSidebar → useCommonSidebar, ButtonVariants → CommonButtonVariants, FORM_ITEM_KEY → COMMON_FORM_ITEM_KEY.
 * @param {string} name
 * @param {'value' | 'type'} kind
 */
export function prefixedName(name, kind) {
  if (kind === 'type' || /^[A-Z][a-z]/.test(name)) return `Common${name}`;
  if (/^use[A-Z]/.test(name)) return `useCommon${name.slice(3)}`;
  if (/^[A-Z0-9_]+$/.test(name)) return `COMMON_${name}`;
  return `common${name.charAt(0).toUpperCase()}${name.slice(1)}`;
}

/** @param {string} p */
const toPosix = (p) => p.split(path.sep).join('/');

/**
 * @param {string} fromDir
 * @param {string} toPath
 */
export function relativeSpecifier(fromDir, toPath) {
  const relative = toPosix(path.relative(fromDir, toPath));
  return relative.startsWith('.') ? relative : `./${relative}`;
}

/**
 * The parts and helpers one src/ui/<component>/index.ts exports.
 * @param {string} indexPath
 * @returns {{ parts: Part[], helpers: Helper[] }}
 */
export function readIndex(indexPath) {
  const source = ts.createSourceFile(
    indexPath,
    readFileSync(indexPath, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
  );
  /** @type {Part[]} */
  const parts = [];
  /** @type {Helper[]} */
  const helpers = [];
  const isExported = (/** @type {ts.Statement} */ statement) =>
    ts.canHaveModifiers(statement) &&
    (ts.getModifiers(statement) ?? []).some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword);
  for (const statement of source.statements) {
    if (ts.isExportDeclaration(statement)) {
      if (
        !statement.moduleSpecifier ||
        !statement.exportClause ||
        !ts.isNamedExports(statement.exportClause)
      ) {
        throw new Error(`${indexPath}: unsupported export form "${statement.getText(source)}"`);
      }
      const from = /** @type {ts.StringLiteral} */ (statement.moduleSpecifier).text;
      for (const element of statement.exportClause.elements) {
        const name = element.name.text;
        const imported = element.propertyName?.text ?? name;
        const typeOnly = statement.isTypeOnly || element.isTypeOnly;
        if (imported === 'default' && from.endsWith('.vue')) {
          parts.push({ name, file: path.resolve(path.dirname(indexPath), from), from: null, imported });
        } else if (!typeOnly && /^[A-Z][a-z]/.test(name)) {
          parts.push({ name, file: null, from, imported }); // a library component, e.g. ComboboxCancel
        } else {
          helpers.push({ name, kind: typeOnly ? 'type' : 'value', from });
        }
      }
    } else if (isExported(statement) && ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (ts.isIdentifier(declaration.name))
          helpers.push({ name: declaration.name.text, kind: 'value', from: null });
      }
    } else if (isExported(statement) && ts.isFunctionDeclaration(statement) && statement.name) {
      helpers.push({ name: statement.name.text, kind: 'value', from: null });
    } else if (
      isExported(statement) &&
      (ts.isTypeAliasDeclaration(statement) || ts.isInterfaceDeclaration(statement))
    ) {
      helpers.push({ name: statement.name.text, kind: 'type', from: null });
    }
  }
  return { parts, helpers };
}

/**
 * Adds the left-most identifier of every type reference and `typeof` query under `node` to `into`.
 * @param {ts.Node} node
 * @param {Set<string>} into
 */
function collectTypeIdentifiers(node, into) {
  const visit = (/** @type {ts.Node} */ current) => {
    /** @type {ts.Node | undefined} */
    let name;
    if (ts.isTypeReferenceNode(current)) name = current.typeName;
    else if (ts.isExpressionWithTypeArguments(current)) name = current.expression;
    else if (ts.isTypeQueryNode(current)) name = current.exprName;
    while (name && (ts.isQualifiedName(name) || ts.isPropertyAccessExpression(name))) {
      name = ts.isQualifiedName(name) ? name.left : name.expression;
    }
    if (name && ts.isIdentifier(name)) into.add(name.text);
    ts.forEachChild(current, visit);
  };
  visit(node);
}

/**
 * Reads what a wrapper must copy from one shadcn SFC: its prop, emit and slot types, the imports and local types
 * those need, and whether it exposes anything. Returns null when a render-function wrapper must be used instead.
 * @param {string} file the shadcn SFC
 * @param {string} wrapperDir where the wrapper will live, for rewriting relative imports
 * @returns {SfcInfo | null}
 */
export function analyzeSfc(file, wrapperDir) {
  const { descriptor, errors } = parseSfc(readFileSync(file, 'utf8'), { filename: file });
  const setup = descriptor.scriptSetup;
  if (errors.length > 0 || !setup) return null;
  // A plain <script> block may hold imports and types the setup block uses (chart/ChartContainer.vue does).
  const code = `${descriptor.script?.content ?? ''}\n${setup.content}`;
  const source = ts.createSourceFile(`${file}.ts`, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);

  /** @type {ts.TypeNode | undefined} */ let propsType;
  /** @type {ts.TypeNode | undefined} */ let emitsType;
  /** @type {ts.TypeNode | undefined} */ let slotsType;
  let hasProps = false;
  let hasEmits = false;
  let hasExpose = false;
  let unsupported = false;
  const visit = (/** @type {ts.Node} */ node) => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      const typeArgument = node.typeArguments?.[0];
      switch (node.expression.text) {
        case 'defineProps':
          hasProps = true;
          if (typeArgument) propsType = typeArgument;
          else if (node.arguments.length > 0) unsupported = true; // runtime props declaration
          break;
        case 'defineEmits':
          hasEmits = true;
          if (typeArgument) emitsType = typeArgument;
          else if (node.arguments.length > 0) unsupported = true;
          break;
        case 'defineSlots':
          slotsType = typeArgument;
          break;
        // useForwardExpose is reka's way to pass on what the part it wraps exposes (ResizablePanel: resize, getSize).
        case 'defineExpose':
        case 'useForwardExpose':
          hasExpose = true;
          break;
        case 'defineModel':
          unsupported = true;
          break;
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  if (unsupported) return null;

  // Typed slots are forwarded one by one, because a dynamic <slot :name> can't index a typed slots object.
  const slotNames =
    slotsType && ts.isTypeLiteralNode(slotsType)
      ? slotsType.members.flatMap((member) =>
          member.name && (ts.isIdentifier(member.name) || ts.isStringLiteral(member.name))
            ? [member.name.text]
            : [],
        )
      : null;

  /** @type {Set<string>} */
  const referenced = new Set();
  for (const typeNode of [propsType, emitsType, slotNames ? slotsType : undefined]) {
    if (typeNode) collectTypeIdentifiers(typeNode, referenced);
  }

  // Local interfaces and type aliases the copied types rely on, transitively, in source order.
  /** @type {Map<string, ts.InterfaceDeclaration | ts.TypeAliasDeclaration>} */
  const declarations = new Map();
  for (const statement of source.statements) {
    if (ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement)) {
      declarations.set(statement.name.text, statement);
    }
  }
  /** @type {Set<string>} */
  const usedLocal = new Set();
  const pending = [...referenced];
  for (let name = pending.pop(); name !== undefined; name = pending.pop()) {
    const declaration = declarations.get(name);
    if (!declaration || usedLocal.has(name)) continue;
    usedLocal.add(name);
    /** @type {Set<string>} */
    const inner = new Set();
    collectTypeIdentifiers(declaration, inner);
    for (const id of inner) {
      referenced.add(id);
      pending.push(id);
    }
  }

  // Every import that binds a referenced identifier, re-emitted as a type-only import relative to the wrapper.
  /** @type {string[]} */
  const imports = [];
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || !statement.importClause) continue;
    const specifier = /** @type {ts.StringLiteral} */ (statement.moduleSpecifier).text;
    const target = specifier.startsWith('.')
      ? relativeSpecifier(wrapperDir, path.resolve(path.dirname(file), specifier))
      : specifier;
    const clause = statement.importClause;
    if (clause.name && referenced.has(clause.name.text))
      imports.push(`import type ${clause.name.text} from '${target}';`);
    if (clause.namedBindings && ts.isNamedImports(clause.namedBindings)) {
      const named = clause.namedBindings.elements
        .filter((element) => referenced.has(element.name.text))
        .map((element) =>
          element.propertyName ? `${element.propertyName.text} as ${element.name.text}` : element.name.text,
        );
      if (named.length > 0) imports.push(`import type { ${named.join(', ')} } from '${target}';`);
    }
  }

  return {
    generic: typeof setup.attrs['generic'] === 'string' ? setup.attrs['generic'] : null,
    hasProps,
    hasEmits,
    hasExpose,
    propsType: propsType ? propsType.getText(source) : null,
    emitsType: emitsType ? emitsType.getText(source) : null,
    slotsType: slotsType && slotNames ? slotsType.getText(source) : null,
    slotNames,
    imports,
    localTypes: [...declarations.keys()]
      .filter((name) => usedLocal.has(name))
      .map((name) => /** @type {ts.Node} */ (declarations.get(name)).getText(source)),
  };
}

/**
 * A wrapper SFC that re-declares the inner part's prop, emit and slot types and forwards everything
 * with reka-ui's useForwardProps(Emits), which never forwards props the consumer didn't set (spec 03 §2.3).
 * @param {{ wrapper: string, innerImport: string, utilsImport: string, sourceLabel: string, info: SfcInfo,
 *   defaults?: WrapperDefaults }} input
 */
export function renderSfcWrapper({ wrapper, innerImport, utilsImport, sourceLabel, info, defaults }) {
  const defaultProps = Object.entries(defaults?.props ?? {});
  const defaultClass = defaults?.class ?? null;
  if ((defaultProps.length > 0 || defaultClass) && !info.hasProps) {
    throw new Error(`${wrapper}: defaults need a part with props`);
  }
  const vueImports = [...(defaultClass ? ['computed'] : []), ...(info.hasExpose ? ['shallowRef'] : [])];
  const forward = info.hasProps ? (info.hasEmits ? 'useForwardPropsEmits' : 'useForwardProps') : null;
  const propsCall = `defineProps<${info.propsType ?? '{}'}>()`;

  const script = [
    `// Generated by \`pnpm ui:wrap\` from ${sourceLabel}. To customize it, add a line "${CUSTOMIZED_MARKER}" here.`,
    ...info.imports,
    ...(forward ? [`import { ${forward} } from 'reka-ui';`] : []),
    ...(vueImports.length > 0 ? [`import { ${vueImports.join(', ')} } from 'vue';`] : []),
    '',
    ...(defaultClass ? [`import { cn } from '${utilsImport}';`] : []),
    `import Inner from '${innerImport}';`,
    '',
    ...info.localTypes.flatMap((declaration) => [declaration, '']),
    `defineOptions({ name: '${wrapper}', inheritAttrs: false });`,
  ];
  if (info.hasProps) {
    const defaultsObject = defaultProps.map(([key, value]) => `${key}: ${value}`).join(', ');
    script.push(
      defaultProps.length > 0
        ? `const props = withDefaults(${propsCall}, { ${defaultsObject} });`
        : `const props = ${propsCall};`,
    );
  }
  if (info.hasEmits) script.push(`const emits = defineEmits<${info.emitsType ?? '{}'}>();`);
  if (info.slotsType) script.push(`defineSlots<${info.slotsType}>();`);
  if (forward) script.push(`const forwarded = ${forward}(props${info.hasEmits ? ', emits' : ''});`);
  if (defaultClass) {
    script.push(
      `const bound = computed(() => ({ ...forwarded.value, class: cn('${defaultClass}', props.class) }));`,
    );
  }
  if (info.hasExpose) {
    script.push(
      'const inner = shallowRef<Record<PropertyKey, unknown> | null>(null);',
      '// Forward whatever the inner part exposes.',
      'defineExpose(',
      '  new Proxy({}, {',
      '    get: (_target, key) => inner.value?.[key],',
      '    has: (_target, key) => inner.value !== null && key in inner.value,',
      '  }),',
      ');',
    );
  }

  const bind = defaultClass ? '{ ...$attrs, ...bound }' : forward ? '{ ...$attrs, ...forwarded }' : '$attrs';
  const ref = info.hasExpose ? ' :ref="(el) => (inner = el as Record<PropertyKey, unknown> | null)"' : '';
  const slots = info.slotNames
    ? info.slotNames.flatMap((name) => [
        `    <template #${name}="slotProps">`,
        `      <slot name="${name}" v-bind="slotProps" />`,
        '    </template>',
      ])
    : [
        '    <template v-for="(_, slotName) in $slots" #[slotName]="slotProps">',
        '      <slot :name="slotName" v-bind="slotProps ?? {}" />',
        '    </template>',
      ];
  return [
    `<script setup lang="ts"${info.generic ? ` generic="${info.generic}"` : ''}>`,
    ...script,
    '</script>',
    '',
    '<template>',
    `  <Inner v-bind="${bind}"${ref}>`,
    ...slots,
    '  </Inner>',
    '</template>',
    '',
  ].join('\n');
}

/**
 * A typed render-function wrapper (spec 03 §2.3 fallback): for parts that are library components, or SFCs whose
 * types can't be copied. It declares no props, so nothing is boolean-cast; everything arrives in attrs. Like the
 * SFC path's `defineExpose` proxy, it re-exposes whatever the inner part exposes, so a template ref on the
 * wrapper reaches the inner component's API (WP 0.3 criterion 2).
 * @param {{ wrapper: string, importLine: string, innerName: string, sourceLabel: string }} input
 */
export function renderFunctionWrapper({ wrapper, importLine, innerName, sourceLabel }) {
  return [
    `// Generated by \`pnpm ui:wrap\` from ${sourceLabel}. To customize it, add a line "${CUSTOMIZED_MARKER}" here.`,
    `import { defineComponent, h, shallowRef, type Component } from 'vue';`,
    '',
    importLine,
    '',
    `const ${wrapper} = defineComponent({`,
    `  name: '${wrapper}',`,
    '  inheritAttrs: false,',
    '  setup(_props, { attrs, slots, expose }) {',
    '    const inner = shallowRef<Record<PropertyKey, unknown> | null>(null);',
    '    const setInner = (el: unknown) => {',
    '      inner.value = el as Record<PropertyKey, unknown> | null;',
    '    };',
    '    // Forward whatever the inner part exposes.',
    '    expose(',
    '      new Proxy(',
    '        {},',
    '        {',
    '          get: (_target, key) => inner.value?.[key],',
    '          has: (_target, key) => inner.value !== null && key in inner.value,',
    '        },',
    '      ),',
    '    );',
    `    return () => h(${innerName} as Component, { ...attrs, ref: setInner }, slots);`,
    '  },',
    `}) as unknown as typeof ${innerName};`,
    '',
    `export default ${wrapper};`,
    '',
  ].join('\n');
}

/**
 * Default prop values as data, for the tests (the defaults map stores TypeScript source text).
 * @param {WrapperDefaults} defaults
 */
export function evaluateDefaults(defaults) {
  /** @type {Record<string, string>} */
  const props = {};
  for (const [key, source] of Object.entries(defaults.props ?? {})) {
    const literal = /^'([^'\\]*)'$/.exec(source);
    if (!literal?.[1])
      throw new Error(`Default ${key}=${source}: only single-quoted string literals are supported`);
    props[key] = literal[1];
  }
  return { props, class: defaults.class ?? null };
}

/**
 * The generated smoke test for one component family (WP 0.3 item 8).
 * @param {{ component: string, entries: { wrapper: string, wrapperImport: string, innerName: string,
 *   innerImport: string, defaults?: WrapperDefaults }[] }} input
 */
export function renderFamilyTest({ component, entries }) {
  const helpers = [
    'expectWrapperForwards',
    ...(entries.some((e) => e.defaults) ? ['expectWrapperDefaults'] : []),
  ];
  const lines = [
    '// Generated by `pnpm ui:wrap`. Do not edit.',
    "import { describe, it } from 'vitest';",
    '',
    `import { ${helpers.join(', ')} } from '../../../test/wrapper-check';`,
    ...entries.map((entry) => entry.innerImport),
    ...entries.map((entry) => `import ${entry.wrapper} from '${entry.wrapperImport}';`),
    '',
    `describe('${component} wrappers', () => {`,
  ];
  for (const entry of entries) {
    lines.push(
      `  it('${entry.wrapper} forwards props, attrs, events and slots', () => {`,
      `    expectWrapperForwards(${entry.wrapper}, ${entry.innerName});`,
      '  });',
    );
    if (entry.defaults) {
      const expected = JSON.stringify(evaluateDefaults(entry.defaults));
      lines.push(
        `  it('${entry.wrapper} applies its defaults from DEFAULTS.md', () => {`,
        `    expectWrapperDefaults(${entry.wrapper}, ${entry.innerName}, ${expected});`,
        '  });',
      );
    }
  }
  lines.push('});', '');
  return lines.join('\n');
}

/** @param {string} file */
export function isCustomized(file) {
  if (!existsSync(file)) return false;
  // The marker must be a line of its own near the top; the generated header only mentions it inside a sentence.
  return readFileSync(file, 'utf8')
    .split('\n')
    .slice(0, 5)
    .some((line) => line.trim() === CUSTOMIZED_MARKER);
}

/**
 * @param {string} file
 * @param {string} contents
 */
async function writeFormatted(file, contents) {
  const options = (await prettier.resolveConfig(file)) ?? {};
  writeFileSync(file, await prettier.format(contents, { ...options, filepath: file }));
}

/**
 * Generates every wrapper, the family tests and the index files.
 * @param {{ root?: string }} [options] the ui-kit package root; tests pass a fixture
 */
export async function generate(options = {}) {
  const root = options.root ?? packageRoot;
  const uiRoot = path.join(root, 'src', 'ui');
  const commonRoot = path.join(root, 'src', 'common');
  /** @type {string[]} */ const written = [];
  /** @type {string[]} */ const kept = [];
  /** @type {string[]} */ const fallbacks = [];
  const components = readdirSync(uiRoot)
    .filter((name) => existsSync(path.join(uiRoot, name, 'index.ts')))
    .sort();
  for (const component of components) {
    const { parts, helpers } = readIndex(path.join(uiRoot, component, 'index.ts'));
    const dir = path.join(commonRoot, component);
    mkdirSync(dir, { recursive: true });
    const uiIndex = relativeSpecifier(dir, path.join(uiRoot, component));
    const utilsImport = relativeSpecifier(dir, path.join(root, 'src', 'lib', 'utils'));
    const indexLines = ['// Generated by `pnpm ui:wrap`. Do not edit.'];
    /** @type {Parameters<typeof renderFamilyTest>[0]['entries']} */
    const testEntries = [];
    for (const part of parts) {
      const wrapper = wrapperName(part.name);
      const defaults = WRAPPER_DEFAULTS[wrapper];
      const info = part.file ? analyzeSfc(part.file, dir) : null;
      const innerName = `Inner${part.name}`;
      const innerImport = part.file
        ? `import ${innerName} from '${relativeSpecifier(dir, part.file)}';`
        : `import { ${part.imported} as ${innerName} } from '${part.from}';`;
      const sourceLabel = part.file
        ? toPosix(path.relative(root, part.file))
        : `${part.from} (${part.imported})`;
      /** @type {string} */ let file;
      /** @type {string} */ let contents;
      if (part.file && info) {
        file = path.join(dir, `${wrapper}.vue`);
        const innerSpecifier = relativeSpecifier(dir, part.file);
        contents = renderSfcWrapper({
          wrapper,
          innerImport: innerSpecifier,
          utilsImport,
          sourceLabel,
          info,
          defaults,
        });
      } else {
        if (defaults) throw new Error(`${wrapper}: defaults are only supported on SFC wrappers`);
        file = path.join(dir, `${wrapper}.ts`);
        fallbacks.push(wrapper);
        contents = renderFunctionWrapper({ wrapper, importLine: innerImport, innerName, sourceLabel });
      }
      const wrapperImport = `./${path.basename(file).replace(/\.ts$/, '')}`;
      indexLines.push(`export { default as ${wrapper} } from '${wrapperImport}';`);
      testEntries.push({ wrapper, wrapperImport, innerName, innerImport, defaults });
      if (isCustomized(file)) {
        kept.push(wrapper);
        continue;
      }
      await writeFormatted(file, contents);
      written.push(wrapper);
    }
    for (const helper of helpers) {
      const keyword = helper.kind === 'type' ? 'export type' : 'export';
      indexLines.push(
        `${keyword} { ${helper.name} as ${prefixedName(helper.name, helper.kind)} } from '${uiIndex}';`,
      );
    }
    await writeFormatted(path.join(dir, 'index.ts'), indexLines.join('\n') + '\n');
    await writeFormatted(
      path.join(dir, `${component}.test.ts`),
      renderFamilyTest({ component, entries: testEntries }),
    );
  }
  const rootIndex = [
    '// Generated by `pnpm ui:wrap`. Do not edit.',
    ...components.map((c) => `export * from './${c}';`),
  ];
  await writeFormatted(path.join(commonRoot, 'index.ts'), rootIndex.join('\n') + '\n');
  return { components, written, kept, fallbacks };
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  const result = await generate();
  console.log(
    `ui:wrap: ${result.components.length} components, ${result.written.length} wrappers written, ` +
      `${result.kept.length} customized kept, ${result.fallbacks.length} render-function wrappers` +
      (result.fallbacks.length > 0 ? ` (${result.fallbacks.join(', ')})` : ''),
  );
}
