/// <reference types="node" />
import { fileURLToPath } from 'node:url';

import tailwindcss from '@tailwindcss/vite';
import vue from '@vitejs/plugin-vue';
import { defineConfig } from 'vite';

// `pnpm --filter @suite/sql-editor dev`: the demo harness in a browser (WP 1.10 item 10). Picks a free port.
export default defineConfig({
  root: fileURLToPath(new URL('./dev', import.meta.url)),
  plugins: [vue(), tailwindcss()],
  server: { strictPort: false },
});
