import js from '@eslint/js';
import suite from '@suite/eslint-plugin';
import vueI18n from '@intlify/eslint-plugin-vue-i18n';
import prettier from 'eslint-config-prettier';
import { defineConfig, globalIgnores } from 'eslint/config';
import security from 'eslint-plugin-security';
import vue from 'eslint-plugin-vue';
import globals from 'globals';
import tseslint from 'typescript-eslint';

const rootDir = import.meta.dirname;

/**
 * Theming design §6: no raw colours in shipped source, so every theme restyles everything (tests may use them).
 * Packages with their own eslint.config.js restate this block with their own `files`.
 */
export const noRawColors = {
  ignores: ['**/__tests__/**', '**/*.test.ts'],
  rules: { 'suite/no-raw-colors': 'error' },
};

/**
 * Suite principles §3.3: shipped code opens connections only through @suite/egress (the rule's ALLOWED_PATHS lists
 * the gate itself). Tests are exempt. Packages with their own eslint.config.js restate this block with their own
 * `files`.
 */
export const noRawNetwork = {
  ignores: ['**/__tests__/**', '**/*.test.ts', '**/*.e2e.ts'],
  rules: { 'suite/no-raw-network': 'error' },
};

/** DOM properties that parse HTML. */
const HTML_SINKS = ['innerHTML', 'outerHTML', 'srcdoc'];
const TEXT_NOT_HTML = 'Render text with {{ }} or textContent, never as HTML (reviewing-for-security, HTML).';

export default defineConfig([
  globalIgnores([
    '**/node_modules/**',
    '**/out/**',
    '**/dist/**',
    '**/coverage/**',
    'playwright-report/**',
    'test-results/**',
    '.suite-dev/**',
    // Composer dependencies, e.g. the code runner's fixture apps after `pnpm code:fixtures`
    '**/vendor/**',
  ]),
  js.configs.recommended,
  tseslint.configs.recommendedTypeChecked,
  vue.configs['flat/recommended'],
  {
    languageOptions: {
      globals: { ...globals.node, ...globals.browser },
      parserOptions: {
        projectService: true,
        tsconfigRootDir: rootDir,
        extraFileExtensions: ['.vue'],
      },
    },
    settings: { suite: { rootDir } },
    plugins: { suite },
    rules: {
      'suite/boundaries': 'error',
      '@typescript-eslint/no-floating-promises': 'error',
    },
  },
  {
    files: ['**/*.vue'],
    languageOptions: { parserOptions: { parser: tseslint.parser } },
  },
  {
    // eslint-plugin-security's recommended rules, as errors, less the ones that only make noise here, and our own
    // security rules (reviewing-for-security).
    plugins: { security },
    rules: {
      ...Object.fromEntries(Object.keys(security.configs.recommended.rules).map((rule) => [rule, 'error'])),
      // Noise only: flags every obj[key] with a computed key, which TypeScript already types (730 hits, none real).
      'security/detect-object-injection': 'off',
      // Noise only: the core and the tools read and write the files the user chose all day (764 hits). Which paths a
      // handler may touch is checked where the path arrives (spec 01 §7), not by the shape of an fs call.
      'security/detect-non-literal-fs-filename': 'off',
      // Noise only: its star-height heuristic flags linear patterns such as (\.\d+)? (63 hits, none exploitable).
      'security/detect-unsafe-regex': 'off',
      // Noise only: flags presence checks such as `password !== ''`; no code compares a secret with input.
      'security/detect-possible-timing-attacks': 'off',
      // Noise only: flags every new RegExp(…) that isn't a literal. Each of its 30 hits escapes its input or splices
      // constants and the app's own strings; none takes a pattern from outside.
      'security/detect-non-literal-regexp': 'off',
      'suite/no-shell-string': 'error',
      'suite/no-raw-open-external': 'error',
      'vue/no-v-html': 'error',
    },
  },
  {
    // Messages, translations (untrusted text from contributors, WP 5.22 §4) and data render as text. Beside
    // vue/no-v-html, these close the other ways into HTML. Tests may reset the DOM with innerHTML.
    ignores: ['**/__tests__/**', '**/test/**', '**/*.test.ts', '**/*.spec.ts', '**/*.e2e.ts', 'e2e/**'],
    rules: {
      'no-restricted-properties': [
        'error',
        ...[...HTML_SINKS, 'insertAdjacentHTML', 'createContextualFragment'].map((property) => ({
          property,
          message: TEXT_NOT_HTML,
        })),
        ...['write', 'writeln'].map((property) => ({ object: 'document', property, message: TEXT_NOT_HTML })),
      ],
      // h('div', { innerHTML }) and other props objects.
      'no-restricted-syntax': [
        'error',
        { selector: `Property[key.name=/^(?:${HTML_SINKS.join('|')})$/]`, message: TEXT_NOT_HTML },
      ],
      // :innerHTML, v-bind:srcdoc, and :inner-h-t-m-l.prop, which Vue camelizes.
      'vue/no-restricted-v-bind': [
        'error',
        {
          argument: `/^(?:${HTML_SINKS.map((sink) => sink.replace(/(?=[A-Z])/g, '-?')).join('|')})$/i`,
          message: TEXT_NOT_HTML,
        },
      ],
    },
  },
  {
    // Imports climbing two or more folders use the package's #<name>/ prefix. The rule applies only in packages/* and
    // apps/desktop, so this glob also reaches packages with their own eslint.config.js. Not .js or .mjs: Node runs
    // those without a bundler, and adds no extensions to subpath-import targets.
    files: ['**/*.{ts,vue}'],
    rules: { 'suite/no-deep-relative': 'error' },
  },
  {
    // Shipped code logs through the structured logger (spec 04 §7), never console.
    files: ['packages/**/*.{ts,vue}', 'apps/**/*.{ts,vue}'],
    ignores: ['**/test/**', '**/*.test.ts', '**/*.e2e.ts'],
    rules: { 'no-console': 'error' },
  },
  { files: ['packages/*/src/**/*.{ts,vue}', 'apps/*/src/**/*.{ts,vue}'], ...noRawColors },
  { files: ['packages/*/src/**/*.{ts,vue}', 'apps/*/src/**/*.{ts,vue}'], ...noRawNetwork },
  {
    // WP 5.21: the core starts every program through util/host.ts, which runs it on the host from a Flatpak. The one
    // exception reads this core's own processes (jobs/identity.ts), whose pids only the sandbox can see.
    files: ['packages/core/src/**/*.ts'],
    ignores: ['packages/core/src/util/host.ts', 'packages/core/src/jobs/identity.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        ...['node:child_process', 'child_process'].map((name) => ({
          name,
          allowTypeImports: true,
          message: 'Start programs through #core/util/host, which runs them on the host from a Flatpak.',
        })),
      ],
    },
  },
  {
    files: ['packages/app/src/**/*.vue'],
    plugins: { '@intlify/vue-i18n': vueI18n },
    rules: { '@intlify/vue-i18n/no-raw-text': 'warn' },
  },
  {
    // End-to-end specs wait for conditions, never for time (WP 2.9 flake control).
    files: ['e2e/specs/**/*.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        ...[
          ['waitForTimeout', "CallExpression[callee.property.name='waitForTimeout']"],
          ['setTimeout', "CallExpression[callee.name='setTimeout']"],
          // globalThis.setTimeout and the like, but not Playwright's test.setTimeout (a test's time limit).
          [
            'setTimeout',
            "CallExpression[callee.property.name='setTimeout']:not([callee.object.name='test'])",
          ],
          ['sleep', "CallExpression[callee.name='sleep']"],
          ['sleep', "CallExpression[callee.property.name='sleep']"],
        ].map(([name, selector]) => ({
          selector,
          message: `No fixed sleeps in e2e specs (${name}): wait for a condition with expect(…) or expect.poll.`,
        })),
      ],
    },
  },
  {
    // JavaScript files and the virtual probe files used by tools/eslint-plugin/test/config.test.js.
    files: ['**/*.{js,mjs,cjs}', '**/__lint_probe__*'],
    extends: [tseslint.configs.disableTypeChecked],
  },
  prettier,
]);
