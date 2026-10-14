import { toRepoRelative } from '../paths.js';

// Theming design §6 (TH6): colours come from theme tokens, so every theme restyles everything. Raw colours (Tailwind
// palette classes, hex, rgb(), hsl(), oklch(), oklab()) are reported in string literals, template literal parts and
// Vue template class/style attributes and expressions. Comments and regular expressions are not code that colours
// anything, so they are ignored.

/** A Tailwind palette colour class (with any variants), or black/white text, background, border, fill or stroke. */
export const PALETTE_CLASS =
  /(^|[\s:'"`])(?:[a-z-]+:)*(?:text|bg|border|ring|outline|fill|stroke|divide|decoration|caret|accent|placeholder|shadow|from|via|to)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d{2,3}\b|(?:text|bg|border|fill|stroke)-(?:black|white)\b/;

/** A colour literal: hex, or a CSS colour function. */
export const COLOR_LITERAL = /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|oklch|oklab)\(/i;

/**
 * Repository paths (a folder ending in "/" or a file) where raw colours are the point, each with its reason. Adding
 * one needs a reason too.
 */
export const ALLOWED = /** @type {Readonly<Record<string, string>>} */ ({
  'packages/ui-kit/src/themes/': 'theme values (theming design §6)',
  'packages/ui-kit/src/ui/': 'vendored shadcn-vue, never hand-edited (spec 03 §2.1 rule 4)',
  'packages/ui-kit/src/gallery/demos/AvatarDemo.vue': 'demo image data URI',
  'packages/app/src/applets/database/features/connections/components/form/IdentitySection.vue':
    'connection colour-picker swatches (theming design §6)',
  'packages/app/src/shared/components/EngineIcon.vue': 'engine logo colours (theming design §6)',
  'packages/app/src/applets/database/features/safety/composables/contrast.ts':
    'black or white text on a user-chosen colour',
  'packages/core/src/importers/beekeeper.ts': "maps another tool's colour names to stored connection colours",
  'packages/core/src/importers/sequel-ace.ts':
    "maps another tool's colour indexes to stored connection colours",
  'packages/mock-core/src/fixtures/':
    'sample connections and projects with the colours a user picked (data, not styling)',
  'packages/contracts/src/themes.ts':
    'the syntax of a theme colour, a pattern built from a string (contracts are frozen)',
});

const MAX_SHOWN = 40;
const shown = (/** @type {string} */ text) =>
  text.length > MAX_SHOWN ? `${text.slice(0, MAX_SHOWN - 1)}…` : text;

/** @type {import('eslint').Rule.RuleModule} */
const rule = {
  meta: {
    type: 'problem',
    docs: { description: 'Ban raw colours outside theme files (theming design §6)' },
    schema: [],
    messages: {
      paletteClass:
        'Use a theme token class (text-warning, text-success, bg-env-production, …) instead of the palette colour in "{{text}}" (theming design §6).',
      colorLiteral:
        'Use a theme token (a token class or var(--…)) instead of the colour literal in "{{text}}"; colour values live in packages/ui-kit/src/themes/ (theming design §6).',
    },
  },
  create(context) {
    const settings = /** @type {{ suite?: { rootDir?: string } }} */ (context.settings);
    const relative = toRepoRelative(settings.suite?.rootDir ?? context.cwd, context.filename);
    if (relative === null || Object.keys(ALLOWED).some((path) => relative.startsWith(path))) return {};

    /**
     * @param {import('estree').Node | object} node
     * @param {string} text
     */
    function check(node, text) {
      const messageId = PALETTE_CLASS.test(text)
        ? 'paletteClass'
        : COLOR_LITERAL.test(text)
          ? 'colorLiteral'
          : null;
      if (messageId) {
        context.report({
          node: /** @type {import('estree').Node} */ (node),
          messageId,
          data: { text: shown(text) },
        });
      }
    }

    /** @type {import('eslint').Rule.RuleListener} */
    const script = {
      Literal(node) {
        if (typeof node.value === 'string') check(node, node.value);
      },
      TemplateElement(node) {
        check(node, node.value.cooked ?? node.value.raw);
      },
    };

    const services = /** @type {{ defineTemplateBodyVisitor?: Function } | undefined} */ (
      context.sourceCode.parserServices
    );
    if (typeof services?.defineTemplateBodyVisitor !== 'function') return script;
    return services.defineTemplateBodyVisitor(
      {
        ...script,
        /** @param {{ key: { name: string }, value: { value: string } | null }} node */
        'VAttribute[directive=false]'(node) {
          if ((node.key.name === 'class' || node.key.name === 'style') && node.value) {
            check(node.value, node.value.value);
          }
        },
      },
      script,
    );
  },
};

export default rule;
