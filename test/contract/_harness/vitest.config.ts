import { fileURLToPath } from 'node:url';

import { defineConfig } from 'vitest/config';

// `pnpm test:contract` (spec 04 §1): every test/contract/*.contract.ts file, against the mock and the core.
export default defineConfig({
  test: {
    name: 'contract',
    root: fileURLToPath(new URL('..', import.meta.url)),
    include: ['*.contract.ts', '_harness/**/*.test.ts'],
  },
});
