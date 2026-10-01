import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      { test: { name: 'scripts', root: 'scripts', include: ['__tests__/**/*.test.mjs'] } },
      {
        test: {
          name: 'packages',
          root: 'packages',
          // Docker-dependent tests (driver conformance, SSH integration, core integration — spec
          // 04-quality.md §1) live under test/integration/ or use these suffixes, so `pnpm test`
          // stays runnable on every OS without Docker (see CONTRIBUTING.md "Decisions worth
          // knowing"). `pnpm test:integration` (WP 1.6) selects them instead.
          exclude: [
            ...configDefaults.exclude,
            '**/dist/**',
            '**/out/**',
            '**/test/integration/**',
            '**/*.integration.test.ts',
            '**/*.conformance.test.ts',
          ],
        },
      },
      'apps/desktop',
      'tools/eslint-plugin',
      'test/env',
    ],
  },
});
