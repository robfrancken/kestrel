import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { ChildProcess } from 'node:child_process';

import { describe, expect, it, vi } from 'vitest';

import { createDockerRunner, type DockerDeps } from '../../src/applets/code/runners/docker';
import type { RunContext } from '../../src/applets/code/runners/types';

// The docker runner's commands (run-code design §3.3), with a fake docker CLI.

function fakeChild(): ChildProcess & { exit(code: number): void } {
  const child = new EventEmitter() as ChildProcess & { exit(code: number): void };
  Object.assign(child, {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    pid: undefined,
    exit: (code: number) => child.emit('close', code, null),
  });
  setImmediate(() => child.emit('spawn'));
  return child;
}

const ctx: RunContext = {
  interpreter: 'php',
  interpreterArgs: ['-d', 'display_errors=stderr'],
  pidToken: 'abc123',
  timeoutSeconds: 30,
  origin: { id: 1 } as never,
  signal: new AbortController().signal,
};

const target = {
  kind: 'docker' as const,
  projectPath: '/code/shop',
  composeFile: 'docker/compose.yaml',
  service: 'laravel.test',
  path: "/var/www/it's here",
};

function setup(results: Partial<Record<'info' | 'ps', { code: number; stdout: string }>> = {}) {
  const child = fakeChild();
  const run = vi.fn<DockerDeps['run']>((_file, args) =>
    Promise.resolve(
      args[0] === 'info'
        ? (results.info ?? { code: 0, stdout: '' })
        : args.includes('ps')
          ? (results.ps ?? { code: 0, stdout: 'mysql\nlaravel.test\n' })
          : { code: 0, stdout: '' },
    ),
  );
  const spawn = vi.fn<DockerDeps['spawn']>(() => child);
  const runner = createDockerRunner({ docker: () => '/usr/local/bin/docker', run, spawn });
  return { child, run, spawn, runner };
}

describe('docker runner', () => {
  it('checks docker and the service, then execs the interpreter with its pid recorded', async () => {
    const { run, spawn, runner } = setup();
    await runner.start(target, ctx);
    expect(run.mock.calls.map(([file, args, opts]) => [file, args, opts.cwd])).toEqual([
      ['/usr/local/bin/docker', ['info'], '/code/shop'],
      [
        '/usr/local/bin/docker',
        ['compose', '-f', 'docker/compose.yaml', 'ps', '--status', 'running', '--services'],
        '/code/shop',
      ],
    ]);
    expect(spawn).toHaveBeenCalledTimes(1);
    const [file, args, options] = spawn.mock.calls[0] ?? [];
    expect(file).toBe('/usr/local/bin/docker');
    expect(args).toEqual([
      'compose',
      '-f',
      'docker/compose.yaml',
      'exec',
      '-T',
      '-w',
      "/var/www/it's here",
      'laravel.test',
      'sh',
      '-c',
      "echo $$ > /tmp/suite-code-abc123.pid; exec 'php' '-d' 'display_errors=stderr'",
    ]);
    expect(options?.cwd).toBe('/code/shop');
  });

  it('leaves out -f without a compose file', async () => {
    const { spawn, runner } = setup();
    await runner.start({ ...target, composeFile: null }, ctx);
    expect(spawn.mock.calls[0]?.[1]?.slice(0, 2)).toEqual(['compose', 'exec']);
  });

  it('kills the process in the container, then the client', async () => {
    const { child, run, runner } = setup();
    const process = await runner.start(target, ctx);
    run.mockClear();
    const killing = process.kill();
    expect(process.kill()).toBe(killing);
    setTimeout(() => child.exit(137), 10);
    await killing;
    expect(run.mock.calls.map(([, args]) => args)).toEqual([
      [
        'compose',
        '-f',
        'docker/compose.yaml',
        'exec',
        '-T',
        'laravel.test',
        'sh',
        '-c',
        'kill -9 "$(cat /tmp/suite-code-abc123.pid)"; rm -f /tmp/suite-code-abc123.pid',
      ],
    ]);
  });

  it('removes the pid file after a normal exit', async () => {
    const { child, run, runner } = setup();
    const process = await runner.start(target, ctx);
    run.mockClear();
    child.exit(0);
    await process.exited;
    await new Promise((resolve) => setImmediate(resolve));
    expect(run.mock.calls.map(([, args]) => args.at(-1))).toEqual(['rm -f /tmp/suite-code-abc123.pid']);
  });

  it('reports dockerNotRunning without docker or when docker info fails', async () => {
    const missing = createDockerRunner({ docker: () => null, run: vi.fn(), spawn: vi.fn() });
    await expect(missing.start(target, ctx)).rejects.toMatchObject({ status: 'dockerNotRunning' });
    const { runner, spawn } = setup({ info: { code: 1, stdout: '' } });
    await expect(runner.start(target, ctx)).rejects.toMatchObject({ status: 'dockerNotRunning' });
    expect(spawn).not.toHaveBeenCalled();
  });

  it('reports serviceNotRunning when the service is not up or ps fails', async () => {
    for (const ps of [
      { code: 0, stdout: 'mysql\n' },
      { code: 1, stdout: 'laravel.test\n' },
    ]) {
      const { runner, spawn } = setup({ ps });
      await expect(runner.start(target, ctx)).rejects.toMatchObject({
        status: 'serviceNotRunning',
        detail: 'laravel.test',
      });
      expect(spawn).not.toHaveBeenCalled();
    }
  });

  it('refuses a pid token that is not hex', async () => {
    const { runner } = setup();
    await expect(runner.start(target, { ...ctx, pidToken: '$(rm -rf /)' })).rejects.toThrow();
  });
});
