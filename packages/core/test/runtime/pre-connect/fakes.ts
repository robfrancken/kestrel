import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';

import { vi } from 'vitest';

import type { PreConnectCommand } from '@suite/contracts';

import type { BuildDeps } from '#core/runtime/pre-connect/command';
import type { Spawn } from '#core/runtime/pre-connect/run';

// Test doubles for the pre-connect command: a spawn that starts fake programs, and a file system with one program.

export const PROGRAM = '/usr/local/bin/token';
export const HOME = '/home/ada';

export interface FakeChild extends EventEmitter {
  pid: number | undefined;
  stdout: PassThrough;
  stderr: PassThrough;
  /** Prints `stdout` and `stderr`, closes both pipes and exits with `code`. */
  finish(code: number, stdout?: string, stderr?: string): void;
}

function fakeChild(): FakeChild {
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const child: FakeChild = Object.assign(new EventEmitter(), {
    pid: 4242,
    stdout,
    stderr,
    finish(code: number, out = '', err = '') {
      if (out) stdout.write(out);
      if (err) stderr.write(err);
      stdout.end();
      stderr.end();
      child.emit('exit', code, null);
    },
  });
  return child;
}

/** What each started program does; `run` counts from 0. */
export type Respond = (child: FakeChild, run: number) => void;

/** Prints `outputs[run]` (the last one for later runs) and exits 0, a moment after it started. */
export const printing =
  (...outputs: string[]): Respond =>
  (child, run) =>
    setImmediate(() => child.finish(0, outputs[Math.min(run, outputs.length - 1)]));

/** Runs until the test finishes it (`children[n].finish(…)`). */
export const waiting: Respond = () => undefined;

/** A spawn whose programs do what `respond` says; `kill` records the trees killed. */
export function fakeCommand(respond: Respond = printing('token-1\n')) {
  const children: FakeChild[] = [];
  const kill = vi.fn<(child: ChildProcess) => void>();
  const spawn = vi.fn<Spawn>(() => {
    const child = fakeChild();
    const run = children.length;
    children.push(child);
    respond(child, run);
    return child as unknown as ChildProcess;
  });
  return { spawn, kill, children };
}

/** A machine with one program, PROGRAM, and one folder, HOME. */
export const buildDeps = (patch: Partial<BuildDeps> = {}): BuildDeps => ({
  platform: 'linux',
  pathEnv: '/usr/bin:/bin',
  home: HOME,
  fs: { isFile: (file) => file === PROGRAM, list: () => [], isDirectory: (dir) => dir === HOME },
  defaultPort: 5432,
  ...patch,
});

export const preConnectCommand = (patch: Partial<PreConnectCommand> = {}): PreConnectCommand => ({
  command: PROGRAM,
  args: ['--host', '{host}', '--user', '{user}'],
  env: { AWS_PROFILE: 'dev' },
  cwd: null,
  output: 'password',
  timeoutSeconds: 30,
  ...patch,
});
