import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { CodeRunEvent } from '@suite/contracts';

import { buildScript, CODE_RUN_LIMITS, newMarker, type LoaderOptions } from '#core/applets/code/script';
import { createStreamParser } from '#core/applets/code/stream';

// Test helper for the PHP loader (run-code design §7): pipes a built script to the local `php` and parses what it
// prints with the run's stream parser, like the local runner does.

let cachedPhp: string | null | undefined;

/**
 * The local `php` these tests can run against, as its PHP_BINARY, or null when there isn't one. It must run a script
 * from a fresh temp folder, as the loader's runs do, and report a binary that exists on this machine. A containerised
 * wrapper such as lerd's `php` fails both, so the PHP suites skip under it instead of failing.
 */
export function usablePhp(): string | null {
  if (cachedPhp !== undefined) return cachedPhp;
  const folder = mkdtempSync(join(tmpdir(), 'suite-php-probe-'));
  try {
    const file = join(folder, 'probe.php');
    writeFileSync(file, '<?php echo PHP_BINARY;');
    const run = spawnSync('php', [file], { encoding: 'utf8', timeout: 10_000 });
    const binary = run.status === 0 ? run.stdout.trim() : '';
    cachedPhp = binary !== '' && existsSync(binary) ? binary : null;
  } catch {
    cachedPhp = null;
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
  return cachedPhp;
}

/** Whether there is a usable local `php` (see usablePhp). */
export function hasPhp(): boolean {
  return usablePhp() !== null;
}

/** Why the PHP suites skip, for their console notice. */
export const NO_PHP_NOTICE =
  'no usable local php (none on PATH, or one that cannot run a script from a temp folder, such as a containerised wrapper)';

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
