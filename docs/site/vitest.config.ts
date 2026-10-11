import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    name: 'docs-site',
    include: ['__tests__/**/*.test.ts'],
  },
});
