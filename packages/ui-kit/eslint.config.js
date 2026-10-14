import { defineConfig, globalIgnores } from 'eslint/config';

import root, { noRawColors, noRawNetwork } from '../../eslint.config.js';

// ESLint uses the config file nearest to each linted file, so inside packages/ui-kit this file replaces the root
// config. It keeps every root rule and adds what is specific to this package (spec 03 §2).
export default defineConfig([
  ...root,
  // The shadcn-vue CLI's output: never edited by hand (spec 03 §2.1, rule 4), so not held to our lint rules.
  globalIgnores(['src/ui/**']),
  {
    // Root rules scoped to "packages/**" don't match from this directory; restate them here.
    files: ['**/*.{ts,vue}'],
    ignores: ['**/test/**', '**/*.test.ts', '**/*.e2e.ts', '*.config.ts'],
    rules: { 'no-console': 'error' },
  },
  { files: ['src/**/*.{ts,vue}'], ...noRawColors },
  { files: ['src/**/*.{ts,vue}'], ...noRawNetwork },
  {
    // Generated wrappers copy shadcn-vue's prop and slot types verbatim, including their `any`s. They must not
    // default their props either: a default would override the inner part's own (spec 03 §2.3).
    files: ['src/common/**'],
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-unsafe-assignment': 'off',
      '@typescript-eslint/no-redundant-type-constituents': 'off',
      'vue/require-default-prop': 'off',
    },
  },
  {
    // Tooling that runs in Node and never ships in the browser bundle: `pnpm ui:*` scripts and tool configs.
    files: ['scripts/**', '*.config.ts'],
    rules: { 'suite/boundaries': 'off' },
  },
]);
