import { execFileSync } from 'node:child_process';
import os from 'node:os';

import { osKey } from './runner.ts';
import type { LoadAverage, Machine } from './types.ts';

// The machine a run happens on, for the report: OS, CPU, load average and commit.

function commit(): string {
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();
  } catch {
    return 'unknown';
  }
}

export function currentMachine(): Machine {
  return {
    os: osKey(process.platform),
    platform: process.platform,
    arch: process.arch,
    cpu: os.cpus()[0]?.model.trim() ?? 'unknown',
    cpus: os.availableParallelism(),
    node: process.version,
    commit: commit(),
    // Windows has no load average (always zeros): the report says so by showing 0.00.
    loadavg: () => os.loadavg() as LoadAverage,
  };
}
