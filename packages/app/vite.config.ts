/// <reference types="node" />
import tailwindcss from '@tailwindcss/vite';
import vue from '@vitejs/plugin-vue';
import { defineConfig } from 'vite';

// `pnpm --filter @suite/app dev` (`pnpm dev:web`): the app in a browser against the mock core (spec 03 §13).
// strictPort false: parallel worktrees each get a free port (spec 04 §2.4).
export default defineConfig({
  plugins: [vue(), tailwindcss()],
  server: { strictPort: false },
});
