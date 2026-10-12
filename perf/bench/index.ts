import type { Benchmark } from './harness';
import { perf1 } from './perf-1-cold-start';
import { perf2 } from './perf-2-idle-memory';
import { perf3 } from './perf-3-first-rows';
import { perf4 } from './perf-4-table-open';
import { perf5 } from './perf-5-scroll';
import { perf6 } from './perf-6-core-memory';
import { perf7 } from './perf-7-input-latency';
import { perf8 } from './perf-8-export';
import { perf9 } from './perf-9-installer-size';

/** Every benchmark, one per PERF ID in perf/budgets.ts. */
export const BENCHMARKS: Benchmark[] = [perf1, perf2, perf3, perf4, perf5, perf6, perf7, perf8, perf9];
