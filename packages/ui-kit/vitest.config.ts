import vue from '@vitejs/plugin-vue';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [vue()],
  test: {
    name: 'ui-kit',
    environment: 'happy-dom',
    include: ['src/**/*.test.ts', 'test/**/*.test.ts', 'scripts/__tests__/**/*.test.mjs'],
  },
});
