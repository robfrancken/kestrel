import { fileURLToPath } from 'node:url';

import { defineConfig } from 'vitest/config';

// `pnpm --filter @suite/sql-tools test:coverage`: the package's tests with branch coverage of the classifier, which must
// stay at 100% (WP 1.4 acceptance criterion 2).
export default defineConfig({
  test: {
    root: fileURLToPath(new URL('..', import.meta.url)),
    include: ['src/**/*.test.ts', 'test/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      include: ['src/classify.ts'],
      reporter: ['text'],
      thresholds: { branches: 100, functions: 100, lines: 100, statements: 100 },
    },
  },
});
