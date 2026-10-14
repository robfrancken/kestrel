import { defineConfig } from 'eslint/config';

import root, { noRawColors, noRawNetwork } from '../../eslint.config.js';

// ESLint uses the config file nearest to each linted file, so inside packages/sql-editor this file replaces the root
// config. It keeps every root rule and adds what is specific to this package.
export default defineConfig([
  ...root,
  {
    // Root rules scoped to "packages/**" don't match from this directory; restate them here.
    files: ['**/*.{ts,vue}'],
    ignores: ['**/test/**', '**/__tests__/**', '**/*.test.ts', '**/*.spec.ts', '*.config.ts'],
    rules: { 'no-console': 'error' },
  },
  { files: ['src/**/*.{ts,vue}'], ...noRawColors },
  { files: ['src/**/*.{ts,vue}'], ...noRawNetwork },
  {
    // Tool configs run in Node and never ship in the browser bundle.
    files: ['*.config.ts'],
    rules: { 'suite/boundaries': 'off' },
  },
]);
