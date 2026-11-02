import { fileURLToPath } from 'node:url';

import { defineConfig } from 'vitest/config';

// `pnpm plugins:registry check <index.json>` (WP 5.2 §3.2): the core's own schema, cross-checks and trust prompt limits
// over the list named in SUITE_REGISTRY_INDEX, as the core will see it. Not part of `pnpm test`.
export default defineConfig({
  test: {
    name: 'plugins',
    root: fileURLToPath(new URL('.', import.meta.url)),
    include: ['*.test.ts'],
  },
});
