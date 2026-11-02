import { fileURLToPath } from 'node:url';

import { defineConfig } from 'vitest/config';

// `pnpm driver:conformance <path>` (WP 5.1 PR 7): conformance.test.ts runs the driver conformance suite against an
// external driver's folder through the real host (scripts/driver-conformance.mjs passes the folder in
// SUITE_DRIVER_PATH). The other files test the runner itself; without SUITE_DRIVER_PATH the run is skipped.
export default defineConfig({
  test: {
    name: 'external-drivers',
    root: fileURLToPath(new URL('.', import.meta.url)),
    include: ['*.test.ts'],
    testTimeout: 60_000,
    hookTimeout: 120_000,
  },
});
