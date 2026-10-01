/// <reference types="node" />
import { fileURLToPath } from 'node:url';

import tailwindcss from '@tailwindcss/vite';
import vue from '@vitejs/plugin-vue';
import { defineConfig } from 'vite';

// `pnpm --filter @freetable/ui-kit dev`: the gallery in a browser (WP 0.3 item 9). Picks a free port.
export default defineConfig({
  root: fileURLToPath(new URL('./dev', import.meta.url)),
  plugins: [vue(), tailwindcss()],
  server: { strictPort: false },
});
