import { launch, markWall, type Benchmark } from './harness';

// PERF-1 (04 §6): from spawning the app's process, with a fresh data dir, to the renderer's
// `welcome-interactive` mark, set when the welcome view accepts input. Budget ≤ 2.0 s.

export const perf1: Benchmark = {
  id: 'PERF-1',
  runTimeoutMs: 120_000,
  async run() {
    const running = await launch();
    try {
      const interactiveAt = await markWall(running.page, 'welcome-interactive');
      return { sample: { value: interactiveAt - running.spawnedAt } };
    } finally {
      await running.close();
    }
  },
};
