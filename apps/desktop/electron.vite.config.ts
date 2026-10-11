import { resolve } from 'node:path';

import tailwindcss from '@tailwindcss/vite';
import vue from '@vitejs/plugin-vue';
import { defineConfig } from 'electron-vite';

// Workspace packages are devDependencies, so electron-vite bundles them.
// Runtime `dependencies` (native or large modules) stay external and ship in node_modules.
export default defineConfig({
  main: {
    build: {
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/main/index.ts'),
          core: resolve(__dirname, 'src/core-entry.ts'),
          // One worker thread per SQLite session (WP 1.3); @suite/driver-sqlite finds it next to the core bundle.
          'sqlite-worker': resolve(__dirname, '../../packages/driver-sqlite/src/worker/worker.ts'),
        },
      },
    },
  },
  preload: {
    build: {
      rollupOptions: {
        input: { index: resolve(__dirname, 'src/preload/index.ts') },
      },
    },
  },
  // The renderer is the Vue app shell from @suite/app (WP 1.8): Vue SFCs and the ui-kit's Tailwind styles.
  renderer: {
    root: resolve(__dirname, 'src/renderer'),
    plugins: [vue(), tailwindcss()],
    build: {
      rollupOptions: {
        input: { index: resolve(__dirname, 'src/renderer/index.html') },
      },
    },
  },
});
