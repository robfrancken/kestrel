import vue from '@vitejs/plugin-vue';
import { defineConfig } from 'vitest/config';

// The command export mounts the real app (Vue components, happy-dom), hence the Vue plugin.
export default defineConfig({
  plugins: [vue()],
  test: {
    name: 'docs-site',
    include: ['__tests__/**/*.test.ts'],
  },
});
