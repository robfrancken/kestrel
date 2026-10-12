import { installers, type Benchmark } from './harness';

// PERF-9 (04 §6): installer sizes from the build (`pnpm package` into apps/desktop/dist). Tracked against the
// 150 MB target, never gated.

export const perf9: Benchmark = {
  id: 'PERF-9',
  runTimeoutMs: 10_000,
  run() {
    const found = installers();
    if (found.length === 0)
      return Promise.resolve({ skip: 'needs "pnpm package" (no installer in apps/desktop/dist)' });
    return Promise.resolve({
      sample: { value: found[0]!.mb },
      detail: Object.fromEntries(found.map((installer) => [installer.file, Number(installer.mb.toFixed(1))])),
    });
  },
};
