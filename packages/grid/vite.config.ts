/// <reference types="node" />
import { fileURLToPath } from 'node:url';

import tailwindcss from '@tailwindcss/vite';
import vue from '@vitejs/plugin-vue';
import { defineConfig } from 'vite';

// `pnpm --filter @suite/grid dev`: the demo harness in a browser (WP 1.9 item 12). Picks a free port.
export default defineConfig({
  root: fileURLToPath(new URL('./dev', import.meta.url)),
  plugins: [vue(), tailwindcss()],
  server: { strictPort: false },
});
