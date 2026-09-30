import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      { test: { name: 'scripts', root: 'scripts', include: ['__tests__/**/*.test.mjs'] } },
      'packages/*',
      'apps/desktop',
      'tools/eslint-plugin',
      'test/env',
    ],
  },
});
