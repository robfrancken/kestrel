import { spawn, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';

import type { CodeRunEvent } from '@suite/contracts';

import { buildScript, CODE_RUN_LIMITS, newMarker, type LoaderOptions } from '../../src/applets/code/script';
import { createStreamParser } from '../../src/applets/code/stream';

// Test helper for the PHP loader (run-code design §7): pipes a built script to the local `php` and parses what it
// prints with the run's stream parser, like the local runner does.

let cachedHasPhp: boolean | undefined;

/** Whether a `php` binary is on PATH. */
export function hasPhp(): boolean {
  cachedHasPhp ??= spawnSync('php', ['-r', 'echo PHP_VERSION;'], { stdio: 'ignore' }).status === 0;
  return cachedHasPhp;
}

export interface ScriptRun {
  events: CodeRunEvent[];
  exitCode: number | null;
  /** The run's marker, for tests that look at the raw stream. */
  marker: string;
}

export interface RunOptions extends Partial<Omit<LoaderOptions, 'limits'>> {
  /** Overrides of single limits; the rest stay CODE_RUN_LIMITS. */
  limits?: Partial<Record<keyof typeof CODE_RUN_LIMITS, number>>;
  /** Extra environment variables for the php process. */
  env?: Record<string, string>;
}

/** Runs an already built script (with the given marker) through `php` and parses its stream. */
export function runRawScript(
  script: string,
  marker: string,
  cwd: string = tmpdir(),
  env: Record<string, string> = {},
): Promise<ScriptRun> {
  return new Promise((resolve, reject) => {
    const events: CodeRunEvent[] = [];
    const parser = createStreamParser(marker, (event) => events.push(event));
    const child = spawn('php', ['-d', 'display_errors=stderr'], {
      cwd,
      env: { ...process.env, ...env },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    child.stdout.on('data', (chunk: Buffer) => parser.push('stdout', chunk));
    child.stderr.on('data', (chunk: Buffer) => parser.push('stderr', chunk));
    child.on('error', reject);
    child.on('close', (exitCode) => {
      parser.end();
      resolve({ events, exitCode, marker });
    });
    child.stdin.end(script);
  });
}

/** Builds the script for `code` with test defaults (plain PHP, no rollback, scratchpad `test`) and runs it. */
export function runScript(code: string, options: RunOptions = {}): Promise<ScriptRun> {
  const { env, limits, ...overrides } = options;
  const loaderOptions: LoaderOptions = {
    marker: newMarker(),
    root: null,
    rollback: false,
    timeoutSeconds: 30,
    scratchpadName: 'test',
    ...overrides,
    // The loader takes any numbers; the type pins CODE_RUN_LIMITS' values.
    limits: { ...CODE_RUN_LIMITS, ...limits } as typeof CODE_RUN_LIMITS,
  };
  return runRawScript(
    buildScript(code, loaderOptions),
    loaderOptions.marker,
    loaderOptions.root ?? tmpdir(),
    env,
  );
}
