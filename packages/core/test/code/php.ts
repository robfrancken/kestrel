import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { cp, mkdtemp, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { CodeRunEvent } from '@suite/contracts';

import { buildScript, CODE_RUN_LIMITS, newMarker, type LoaderOptions } from '#core/applets/code/script';
import { defaultRuntimeSearch, runnableCandidate } from '#core/runtimes/candidates';
import { which } from '#core/util/which';
import { createStreamParser } from '#core/applets/code/stream';

// Test helper for the PHP loader (run-code design §7): pipes a built script to the local `php` and parses what it
// prints with the run's stream parser, like the local runner does.

let cachedPhp: string | null | undefined;

/**
 * The local `php` these tests can run against, as its PHP_BINARY, or null when there isn't one. These suites and the
 * fixture setup run `php` and `composer` by name, so it is the `php` PATH resolves to, and null without running it
 * when that is a wrapper (Lerd's starts a container when it runs; runnableCandidate). It must run a script from a fresh
 * temp folder, as the loader's runs do, and report a binary that exists on this machine.
 */
export function usablePhp(): string | null {
  if (cachedPhp !== undefined) return cachedPhp;
  const search = defaultRuntimeSearch();
  const onPath = which('php', search);
  const runnable = onPath === null ? null : runnableCandidate(onPath, search);
  if (runnable === null || runnable.wrapper !== null) return (cachedPhp = null);
  const program = runnable.binary;
  const folder = mkdtempSync(join(tmpdir(), 'suite-php-probe-'));
  try {
    const file = join(folder, 'probe.php');
    writeFileSync(file, '<?php echo PHP_BINARY;');
    const run = spawnSync(program, [file], { encoding: 'utf8', timeout: 10_000 });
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

/** Builds the script for `code` with test defaults (plain PHP, level write, scratchpad `test`) and runs it. */
export function runScript(code: string, options: RunOptions = {}): Promise<ScriptRun> {
  const { env, limits, ...overrides } = options;
  const loaderOptions: LoaderOptions = {
    marker: newMarker(),
    root: null,
    level: 'write',
    expectWrites: null,
    rollbackOptional: false,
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

export const LARAVEL_FIXTURE = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'laravel');

const copies: string[] = [];

/**
 * A temp copy of the Laravel fixture with its own SQLite files (copied as seeded) and `vendor/` symlinked, for tests
 * whose runs commit. Remove the copies with removeFixtureCopies().
 */
export async function fixtureCopy(): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), 'suite-code-fixture-'));
  copies.push(folder);
  const vendor = join(LARAVEL_FIXTURE, 'vendor');
  await cp(LARAVEL_FIXTURE, folder, { recursive: true, filter: (source) => source !== vendor });
  await symlink(vendor, join(folder, 'vendor'), 'junction');
  return folder;
}

export async function removeFixtureCopies(): Promise<void> {
  await Promise.all(copies.splice(0).map((folder) => rm(folder, { recursive: true, force: true })));
}

export type EventOf<T extends CodeRunEvent['type']> = Extract<CodeRunEvent, { type: T }>;

/** The run's events of one type, in order. */
export const ofType = <T extends CodeRunEvent['type']>(run: ScriptRun, type: T): Array<EventOf<T>> =>
  run.events.filter((event): event is EventOf<T> => event.type === type);
export const statuses = (run: ScriptRun) => ofType(run, 'status').map((event) => event.code);
/** What the run echoed. */
export const stdout = (run: ScriptRun) =>
  ofType(run, 'output')
    .filter((event) => event.stream === 'stdout')
    .map((event) => event.text)
    .join('');

/** `User::count()` in the Laravel fixture at `root`, as the result node. */
export async function userCount(root: string): Promise<unknown> {
  return ofType(await runScript('User::count()', { root }), 'result')[0]?.node;
}
