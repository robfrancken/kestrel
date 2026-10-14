import { fileURLToPath } from 'node:url';

import { defineConfig } from 'vitest/config';

const here = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));

// `pnpm test:egress` (suite principles §3.3): the recorder's own tests, then the whole contract suite with every
// TCP destination recorded; a contract file fails if it reached a host no gate listed.
export default defineConfig({
  test: {
    projects: [
      { test: { name: 'egress', root: here('.'), include: ['*.test.ts'] } },
      {
        test: {
          name: 'egress-contract',
          root: here('../contract'),
          include: ['*.contract.ts'],
          setupFiles: [here('setup.ts')],
        },
      },
    ],
  },
});
