import js from '@eslint/js';
import suite from '@suite/eslint-plugin';
import vueI18n from '@intlify/eslint-plugin-vue-i18n';
import prettier from 'eslint-config-prettier';
import { defineConfig, globalIgnores } from 'eslint/config';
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
