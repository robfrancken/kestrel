import js from '@eslint/js';
import freetable from '@freetable/eslint-plugin';
import vueI18n from '@intlify/eslint-plugin-vue-i18n';
import prettier from 'eslint-config-prettier';
import { defineConfig, globalIgnores } from 'eslint/config';
import vue from 'eslint-plugin-vue';
import globals from 'globals';
import tseslint from 'typescript-eslint';

const rootDir = import.meta.dirname;

export default defineConfig([
  globalIgnores([
    '**/node_modules/**',
    '**/out/**',
    '**/dist/**',
    '**/coverage/**',
    'playwright-report/**',
    'test-results/**',
    '.freetable-dev/**',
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
    settings: { freetable: { rootDir } },
    plugins: { freetable },
    rules: {
      'freetable/boundaries': 'error',
      '@typescript-eslint/no-floating-promises': 'error',
    },
  },
  {
    files: ['**/*.vue'],
    languageOptions: { parserOptions: { parser: tseslint.parser } },
  },
  {
    // Shipped code logs through the structured logger (spec 04 §7), never console.
    files: ['packages/**/*.{ts,vue}', 'apps/**/*.{ts,vue}'],
    ignores: ['**/test/**', '**/*.test.ts', '**/*.e2e.ts'],
    rules: { 'no-console': 'error' },
  },
  {
    files: ['packages/app/src/**/*.vue'],
    plugins: { '@intlify/vue-i18n': vueI18n },
    rules: { '@intlify/vue-i18n/no-raw-text': 'warn' },
  },
  {
    // JavaScript files and the virtual probe files used by tools/eslint-plugin/test/config.test.js.
    files: ['**/*.{js,mjs,cjs}', '**/__lint_probe__*'],
    extends: [tseslint.configs.disableTypeChecked],
  },
  prettier,
]);
