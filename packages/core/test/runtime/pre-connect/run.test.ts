import type { ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { tmpdir } from 'node:os';
import { PassThrough } from 'node:stream';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { isSuiteError, type SuiteError } from '@suite/contracts';

import type { Invocation } from '#core/runtime/pre-connect/command';
import {
  OUTPUT_CAP,
  PIPE_GRACE_MS,
  invocationChildEnvironment,
  runInvocation,
  type Spawn,
} from '#core/runtime/pre-connect/run';

// Database 1.x §7.1 "Failures", §7.4 rows 6 and 9: running a resolved pre-connect command without a shell, with a
// timeout, cancel and output caps, and an error detail that never carries its output.

const CANARY = 'canary-5d1e0b';

interface FakeChild extends EventEmitter {
  pid: number | undefined;
  stdout: PassThrough;
  stderr: PassThrough;
  /** Closes both pipes and exits, as a program with no background children does. */
  finish(code: number | null, signal?: NodeJS.Signals | null): void;
}

function fakeChild(): FakeChild {
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const child: FakeChild = Object.assign(new EventEmitter(), {
    pid: 4242,
    stdout,
    stderr,
    finish(code: number | null, signal: NodeJS.Signals | null = null) {
      stdout.end();
      stderr.end();
      child.emit('exit', code, signal);
    },
  });
  return child;
}

function fakeSpawn(child = fakeChild()) {
  const spawn = vi.fn<Spawn>(() => child as unknown as ChildProcess);
  return { child, spawn };
}

const invocation = (patch: Partial<Invocation> = {}): Invocation => ({
  program: '/usr/local/bin/aws',
  args: ['rds', 'generate-db-auth-token'],
  env: { AWS_PROFILE: 'env-profile-value' },
  dbEnv: { SUITE_DB_ENGINE: 'postgres', SUITE_DB_HOST: 'db.example.com' },
  pathEnv: '/usr/bin:/bin:/opt/homebrew/bin',
  cwd: '/home/ada',
  output: 'password',
  timeoutMs: 30_000,
  ...patch,
});

/** `baseEnv` is what the child inherits: nothing by default, so the runner's own environment can't change a result. */
function setup(patch: Partial<Invocation> = {}, scrubValues: string[] = [], baseEnv: NodeJS.ProcessEnv = {}) {
  const { child, spawn } = fakeSpawn();
  const kill = vi.fn();
  const controller = new AbortController();
  const run = runInvocation(invocation(patch), {
    spawn,
    kill,
    signal: controller.signal,
    scrubValues,
    baseEnv,
  });
  // Observed as settled without an unhandled rejection in the meantime.
  const outcome = run.then(
    (result) => ({ ok: true as const, result }),
    (error: unknown) => ({ ok: false as const, error }),
  );
  return { child, spawn, kill, controller, run, outcome };
}

async function rejection(run: Promise<unknown>): Promise<SuiteError> {
  try {
    await run;
  } catch (error) {
    if (isSuiteError(error)) return error;
    throw error;
  }
  throw new Error('expected a SuiteError');
}

/** No part of the error mentions any of `texts`. */
function expectAbsent(error: SuiteError, texts: string[]): void {
  const all = [error.message, error.detail ?? '', error.hint ?? '', JSON.stringify(error)];
  for (const text of texts) for (const part of all) expect(part).not.toContain(text);
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe('runInvocation: spawning', () => {
  it('spawns the program without a shell, stdin closed, in its folder, with its environment', async () => {
    const { child, spawn, run } = setup({}, [], {
      PGPASSWORD: 'inherited-secret',
      MYSQL_PWD: 'inherited-secret',
      SUITE_TEST_INHERITED: 'kept',
    });
    child.finish(0);
    await run;

    expect(spawn).toHaveBeenCalledTimes(1);
    const [program, args, options] = spawn.mock.calls[0]!;
    expect(program).toBe('/usr/local/bin/aws');
    expect(args).toEqual(['rds', 'generate-db-auth-token']);
    expect(options).toMatchObject({ shell: false, stdio: ['ignore', 'pipe', 'pipe'], cwd: '/home/ada' });
    expect(Object.keys(options!).sort()).toEqual(['cwd', 'env', 'shell', 'stdio']);
    const env = options!.env!;
    expect(env.PATH).toBe('/usr/bin:/bin:/opt/homebrew/bin');
    expect(env.SUITE_DB_ENGINE).toBe('postgres');
    expect(env.SUITE_DB_HOST).toBe('db.example.com');
    expect(env.AWS_PROFILE).toBe('env-profile-value');
    expect(env.SUITE_TEST_INHERITED).toBe('kept');
    expect(env).not.toHaveProperty('PGPASSWORD');
    expect(env).not.toHaveProperty('MYSQL_PWD');
  });

  it('passes every argument as one argv entry, exactly as given', async () => {
    const args = [
      'a"b',
      '50%',
      'wow!',
      'x^y',
      'a&b',
      'a|b',
      '<in',
      'out>',
      '(x)',
      'two words',
      '"%!^&|<>() "',
      '',
    ];
    const { child, spawn, run } = setup({ args });
    child.finish(0);
    await run;
    expect(spawn.mock.calls[0]![1]).toEqual(args);
  });

  it('spawns nothing when the signal is already aborted', async () => {
    const { spawn } = fakeSpawn();
    const controller = new AbortController();
    controller.abort();
    const error = await rejection(
      runInvocation(invocation(), { spawn, signal: controller.signal, scrubValues: [] }),
    );
    expect(error.code).toBe('CANCELLED');
    expect(error.data).toMatchObject({ phase: 'preConnect' });
    expect(spawn).not.toHaveBeenCalled();
  });
});

describe('invocationChildEnvironment', () => {
  it("layers the inherited environment (secrets removed) < PATH < the invocation's variables", () => {
    const base = { PATH: '/inherited', HOME: '/home/ada', PGPASSFILE: '/x', AWS_PROFILE: 'inherited' };
    expect(invocationChildEnvironment(invocation(), base, 'darwin')).toEqual({
      HOME: '/home/ada',
      PATH: '/usr/bin:/bin:/opt/homebrew/bin',
      AWS_PROFILE: 'env-profile-value',
      SUITE_DB_ENGINE: 'postgres',
      SUITE_DB_HOST: 'db.example.com',
    });
    expect(invocationChildEnvironment(invocation({ env: { PATH: '/mine' } }), base, 'darwin').PATH).toBe(
      '/mine',
    );
  });

  it('on Windows, each layer replaces names that differ only in case', () => {
    const base = { Path: 'C:\\Windows', PgPassword: 'x', ComSpec: 'C:\\Windows\\cmd.exe' };
    const win = invocation({
      pathEnv: 'C:\\tools',
      env: { aws_profile: 'p' },
      dbEnv: { SUITE_DB_ENGINE: 'postgres' },
    });
    expect(invocationChildEnvironment(win, base, 'win32')).toEqual({
      ComSpec: 'C:\\Windows\\cmd.exe',
      PATH: 'C:\\tools',
      aws_profile: 'p',
      SUITE_DB_ENGINE: 'postgres',
    });
    const own = invocation({ pathEnv: 'C:\\tools', env: { path: 'C:\\mine' }, dbEnv: {} });
    expect(invocationChildEnvironment(own, base, 'win32')).toEqual({
      ComSpec: 'C:\\Windows\\cmd.exe',
      path: 'C:\\mine',
    });
  });
});

describe('runInvocation: results', () => {
  it('resolves with the decoded stdout, exit code and duration on exit 0', async () => {
    const { child, run } = setup();
    child.stdout.write(Buffer.from(`${CANARY}-é`));
    child.stdout.write(Buffer.from([0xe2, 0x82])); // "€" split across chunks
    child.stdout.write(Buffer.from([0xac, 0x0a]));
    child.finish(0);
    const result = await run;
    expect(result).toEqual({
      stdout: `${CANARY}-é€\n`,
      exitCode: 0,
      durationMs: expect.any(Number) as number,
    });
    expect(result.durationMs).toBeGreaterThanOrEqual(0);
  });

  it('accepts exactly 64 kB of stdout', async () => {
    const { child, run, kill } = setup();
    child.stdout.write('a'.repeat(OUTPUT_CAP));
    child.finish(0);
    expect((await run).stdout).toHaveLength(OUTPUT_CAP);
    expect(kill).not.toHaveBeenCalled();
  });

  it('kills the tree and fails, without echoing it, on stdout over 64 kB', async () => {
    const { child, run, kill } = setup();
    const stdout = `${CANARY}\n`.padEnd(OUTPUT_CAP + 1, 'x');
    child.stdout.write(stdout.slice(0, 1000));
    child.stdout.write(stdout.slice(1000));
    const error = await rejection(run);
    expect(error.code).toBe('TOOL_FAILED');
    expect(error.message).toBe('aws printed more than 64 kB');
    expect(error.data).toMatchObject({ phase: 'preConnect' });
    expectAbsent(error, [CANARY]);
    expect(kill).toHaveBeenCalledWith(child);
  });

  it('kills the tree and uses what was read when the pipes stay open 500 ms after exit', async () => {
    vi.useFakeTimers();
    const { child, outcome, kill } = setup();
    child.stdout.write(`${CANARY}\n`);
    await vi.advanceTimersByTimeAsync(0);
    child.emit('exit', 0, null); // a background child still holds stdout and stderr
    let settled = false;
    void outcome.then(() => (settled = true));
    await vi.advanceTimersByTimeAsync(PIPE_GRACE_MS - 1);
    expect(settled).toBe(false);
    expect(kill).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(kill).toHaveBeenCalledWith(child);
    expect(await outcome).toEqual({
      ok: true,
      result: { stdout: `${CANARY}\n`, exitCode: 0, durationMs: expect.any(Number) as number },
    });
    expect(child.stdout.destroyed).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("doesn't wait for the grace period when the pipes close after exit", async () => {
    vi.useFakeTimers();
    const { child, outcome, kill } = setup();
    child.stdout.write('tok\n');
    child.emit('exit', 0, null);
    child.stdout.end();
    child.stderr.end();
    await vi.advanceTimersByTimeAsync(0);
    expect(await outcome).toMatchObject({ ok: true, result: { stdout: 'tok\n' } });
    expect(kill).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('runInvocation: timeout and cancel', () => {
  it("kills the tree and rejects TIMEOUT after the invocation's timeout", async () => {
    vi.useFakeTimers();
    const { child, outcome, kill } = setup({ timeoutMs: 5000 });
    let settled = false;
    void outcome.then(() => (settled = true));
    await vi.advanceTimersByTimeAsync(4999);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const result = await outcome;
    expect(result.ok).toBe(false);
    const error = (result as { error: SuiteError }).error;
    expect(error.code).toBe('TIMEOUT');
    expect(error.message).toBe("aws didn't finish within 5 s");
    expect(error.data).toMatchObject({ phase: 'preConnect' });
    expect(kill).toHaveBeenCalledWith(child);
    expect(child.stdout.destroyed).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    child.emit('exit', null, 'SIGTERM'); // the kill landing afterwards starts no grace period
    expect(vi.getTimerCount()).toBe(0);
    expect(kill).toHaveBeenCalledTimes(1);
  });

  it('stops the timeout at exit, leaving only the grace period', async () => {
    vi.useFakeTimers();
    const { child, outcome } = setup({ timeoutMs: 1000 });
    child.stdout.write('tok\n');
    await vi.advanceTimersByTimeAsync(900);
    child.emit('exit', 0, null); // pipes held open
    await vi.advanceTimersByTimeAsync(PIPE_GRACE_MS);
    expect(await outcome).toMatchObject({ ok: true, result: { stdout: 'tok\n' } });
  });

  it('kills the tree and rejects CANCELLED when the signal aborts, removing its listener', async () => {
    vi.useFakeTimers();
    const { child, spawn } = fakeSpawn();
    const kill = vi.fn();
    const controller = new AbortController();
    const remove = vi.spyOn(controller.signal, 'removeEventListener');
    const run = runInvocation(invocation(), { spawn, kill, signal: controller.signal, scrubValues: [] });
    child.stdout.write(`${CANARY}\n`);
    controller.abort();
    child.emit('exit', null, 'SIGTERM'); // the kill landing at once starts no grace period
    const error = await rejection(run);
    expect(error.code).toBe('CANCELLED');
    expect(error.data).toMatchObject({ phase: 'preConnect' });
    expectAbsent(error, [CANARY]);
    expect(kill).toHaveBeenCalledWith(child);
    expect(remove).toHaveBeenCalledWith('abort', expect.any(Function));
    expect(vi.getTimerCount()).toBe(0);
  });

  it('removes the abort listener and clears its timers on success', async () => {
    vi.useFakeTimers();
    const { child, spawn } = fakeSpawn();
    const controller = new AbortController();
    const add = vi.spyOn(controller.signal, 'addEventListener');
    const remove = vi.spyOn(controller.signal, 'removeEventListener');
    const run = runInvocation(invocation(), {
      spawn,
      kill: vi.fn(),
      signal: controller.signal,
      scrubValues: [],
    });
    child.finish(0);
    await vi.advanceTimersByTimeAsync(0);
    await run;
    expect(remove).toHaveBeenCalledWith('abort', add.mock.calls[0]![1]);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('runInvocation: failures', () => {
  it("reports a non-zero exit with the program's name and exit code", async () => {
    const { child, run, kill } = setup();
    child.stdout.write(`${CANARY}\n`);
    child.finish(255);
    const error = await rejection(run);
    expect(error.code).toBe('TOOL_FAILED');
    expect(error.message).toBe('aws failed (exit code 255)');
    expect(error.data).toEqual({ phase: 'preConnect', exitCode: 255 });
    expectAbsent(error, [CANARY, 'generate-db-auth-token', 'AWS_PROFILE', 'env-profile-value']);
    expect(kill).not.toHaveBeenCalled();
  });

  it('reports a signal', async () => {
    const { child, run } = setup();
    child.finish(null, 'SIGKILL');
    const error = await rejection(run);
    expect(error.code).toBe('TOOL_FAILED');
    expect(error.message).toBe('aws failed (signal SIGKILL)');
    expect(error.data).toEqual({ phase: 'preConnect', exitCode: null, signal: 'SIGKILL' });
  });

  it('scrubs the detail of the output, the scrub values and the variable values, then redacts it', async () => {
    const { child, run } = setup({ env: { AWS_PROFILE: 'env-secret', VAULT_ADDR: 'https://vault' } }, [
      'user-secret',
    ]);
    child.stdout.write('line-secret-1\r\n  line-secret-2  \n');
    child.stderr.write('saw line-secret-1 and line-secret-2\n');
    child.stderr.write('as user-secret with env-secret at https://vault\n');
    child.stderr.write('url postgres://u:pw-secret@h/db\n');
    child.finish(1);
    const error = await rejection(run);
    expect(error.detail).toBe('saw *** and ***\nas *** with *** at ***\nurl postgres://u:[redacted]@h/db\n');
    expectAbsent(error, ['line-secret', 'user-secret', 'env-secret', 'https://vault', 'pw-secret']);
  });

  // Security review L3: a failing tool can echo what it inherited, such as a vault or cloud credential.
  it('masks the inherited variables whose names look secret, from 4 characters on', async () => {
    const { child, run } = setup({}, [], {
      VAULT_TOKEN: 'hvs.inherited-vault-1',
      AWS_SECRET_ACCESS_KEY: 'inherited-aws-secret-2',
      my_db_password: 'inherited-lower-3',
      GITHUB_TOKEN: 'abc',
      SUITE_TEST_PLAIN: 'plain-inherited-4',
    });
    child.stderr.write('token hvs.inherited-vault-1, key inherited-aws-secret-2, pw inherited-lower-3\n');
    child.stderr.write('short abc, plain plain-inherited-4\n');
    child.finish(1);
    const error = await rejection(run);
    expect(error.detail).toBe('token ***, key ***, pw ***\nshort abc, plain plain-inherited-4\n');
    expectAbsent(error, ['hvs.inherited-vault-1', 'inherited-aws-secret-2', 'inherited-lower-3']);
  });

  it('masks a value that contains another whole', async () => {
    const { child, run } = setup({ env: { AWS_PROFILE: 'xx-ab-yy' } });
    child.stdout.write('ab\n');
    child.stderr.write('profile xx-ab-yy\n');
    child.finish(1);
    expect((await rejection(run)).detail).toBe('profile ***\n');
  });

  it('masks secrets that overlap as one, leaving nothing of either', async () => {
    const { child, run } = setup({ env: { AWS_PROFILE: 'def-ghi' } });
    child.stdout.write('abc-def\n');
    child.stderr.write('saw abc-def-ghi.\n');
    child.finish(1);
    expect((await rejection(run)).detail).toBe('saw ***.\n');
  });

  it('leaves no part of a secret the 64 kB stderr cut started inside', async () => {
    // 1,000 hex characters with no repeats to speak of.
    const token = Array.from({ length: 16 }, (_, i) => createHash('sha256').update(String(i)).digest('hex'))
      .join('')
      .slice(0, 1000);
    const { child, run } = setup();
    child.stdout.write(`${token}\n`);
    child.stderr.write(token.repeat(70)); // the kept 65,536 bytes start 464 characters into a copy
    child.finish(1);
    const error = await rejection(run);
    const texts = [error.message, error.detail ?? '', JSON.stringify(error)];
    for (let at = 0; at + 16 <= token.length; at++)
      for (const text of texts) expect(text).not.toContain(token.slice(at, at + 16));
    expect(error.detail).toBe('***');
  });

  it('leaves no part of a secret at the end of stderr when the grace period closed the pipes', async () => {
    vi.useFakeTimers();
    const token = 'tok-9f3a61c0e7b24d58';
    const { child, run, kill } = setup({ env: {} });
    const outcome = rejection(run);
    child.stdout.write(`${token}\n`);
    // A background child was writing the token to stderr when its pipes were closed.
    const written = `the token request failed: ${token.slice(0, 12)}`;
    child.stderr.write(written);
    await vi.advanceTimersByTimeAsync(0);
    child.emit('exit', 1, null);
    await vi.advanceTimersByTimeAsync(PIPE_GRACE_MS);
    expect(kill).toHaveBeenCalledWith(child);
    const error = await outcome;
    for (let at = 0; at + 4 <= token.length; at++)
      expect(error.detail).not.toContain(token.slice(at, at + 4));
    // As many characters as the longest secret less one could leave are masked.
    expect(error.detail).toBe(`${written.slice(0, written.length - (token.length - 1))}***`);
  });

  it('masks only the cut end of stderr, less a character the cut split, when the grace period closed the pipes', async () => {
    vi.useFakeTimers();
    const { child, run } = setup({ env: {} }, ['abcdef']);
    const outcome = rejection(run);
    // 20 characters, then the first byte of an "é".
    child.stderr.write(Buffer.concat([Buffer.from('x'.repeat(20)), Buffer.from('é').subarray(0, 1)]));
    await vi.advanceTimersByTimeAsync(0);
    child.emit('exit', 1, null);
    await vi.advanceTimersByTimeAsync(PIPE_GRACE_MS);
    // The longest secret less one: 5 characters.
    expect((await outcome).detail).toBe(`${'x'.repeat(15)}***`);
  });

  it('drops a character the 64 kB stderr cut split', async () => {
    const { child, run } = setup({ env: {} }, ['q']);
    // 600 + 65,500 + 1 bytes: the kept 65,536 start on the second byte of an "é".
    child.stderr.write(`${'é'.repeat(300)}${'q'.repeat(65_500)}z`);
    child.finish(1);
    expect((await rejection(run)).detail).toBe(`${'é'.repeat(17)}***z`);
  });

  it('scrubs the detail of the credentials a JSON output carries', async () => {
    const { child, run } = setup({ output: 'credentials' });
    child.stdout.write(
      JSON.stringify({ data: { password: 'json-"secret', username: 'json-user' } }, null, 2),
    );
    child.stderr.write('lease for json-user: json-"secret\n');
    child.finish(2);
    const error = await rejection(run);
    expect(error.detail).toBe('lease for ***: ***\n');
  });

  it('keeps the last 2,048 characters of stderr as the detail', async () => {
    const { child, run } = setup();
    child.stderr.write(`${CANARY}${'e'.repeat(70 * 1024)}`);
    child.stderr.write('the end');
    child.finish(2);
    const error = await rejection(run);
    expect(error.detail).toHaveLength(2048);
    expect(error.detail!.endsWith('eeethe end')).toBe(true);
    expectAbsent(error, [CANARY]);
  });

  it('gives no detail when stderr is empty', async () => {
    const { child, run } = setup();
    child.finish(3);
    expect((await rejection(run)).detail).toBeUndefined();
  });

  it('reports ENOENT and EACCES as TOOL_NOT_FOUND, without the arguments', async () => {
    for (const code of ['ENOENT', 'EACCES']) {
      const { child, run } = setup();
      child.pid = undefined;
      const error = Object.assign(new Error(`spawn /usr/local/bin/aws ${code}`), {
        code,
        path: '/usr/local/bin/aws',
        spawnargs: ['rds', 'generate-db-auth-token'],
      });
      child.emit('error', error);
      const failure = await rejection(run);
      expect(failure.code).toBe('TOOL_NOT_FOUND');
      expect(failure.message).toBe('aws could not be started');
      expect(failure.data).toMatchObject({ phase: 'preConnect' });
      expectAbsent(failure, ['generate-db-auth-token']);
    }
  });

  it('reports other spawn errors as TOOL_FAILED with the code only', async () => {
    const { child, run } = setup();
    child.emit('error', Object.assign(new Error(`spawn E2BIG ${CANARY}`), { code: 'E2BIG' }));
    const error = await rejection(run);
    expect(error.code).toBe('TOOL_FAILED');
    expect(error.message).toBe('aws could not be started (E2BIG)');
    expect(error.data).toMatchObject({ phase: 'preConnect' });
    expectAbsent(error, [CANARY]);
  });

  it('turns a spawn that throws into TOOL_FAILED without its message', async () => {
    const spawn = vi.fn(() => {
      throw new TypeError(`The argument 'args[1]' must be a string without null bytes. Received '${CANARY}'`);
    }) as unknown as Spawn;
    const error = await rejection(
      runInvocation(invocation(), { spawn, signal: new AbortController().signal, scrubValues: [] }),
    );
    expect(error.code).toBe('TOOL_FAILED');
    expect(error.message).toBe('aws could not be started');
    expect(error.data).toMatchObject({ phase: 'preConnect' });
    expectAbsent(error, [CANARY]);
  });
});

describe('runInvocation: a real child process', () => {
  const node = (script: string, args: string[] = [], patch: Partial<Invocation> = {}) =>
    invocation({
      program: process.execPath,
      args: ['-e', script, ...args],
      env: {},
      dbEnv: { SUITE_DB_HOST: 'db.example.com' },
      cwd: tmpdir(),
      ...patch,
    });

  it('runs node with the arguments and environment given, and reads its output', async () => {
    vi.stubEnv('PGPASSWORD', 'inherited-secret');
    const arg = 'a"b %PATH% !x! ^ & | < > ( ) $HOME `id` *';
    const script =
      'process.stdout.write(JSON.stringify({ canary: "' +
      CANARY +
      '", arg: process.argv[1], host: process.env.SUITE_DB_HOST, pg: process.env.PGPASSWORD ?? null }))';
    const result = await runInvocation(node(script, [arg]), {
      signal: new AbortController().signal,
      scrubValues: [],
    });
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ canary: CANARY, arg, host: 'db.example.com', pg: null });
  });

  it.skipIf(process.platform === 'win32')(
    'kills a background child holding the pipes and uses what was read',
    async () => {
      const script =
        'const c = require("child_process").spawn(process.execPath, ["-e", "setTimeout(() => {}, 20000)"], ' +
        '{ stdio: ["ignore", "inherit", "inherit"] }); c.unref(); process.stdout.write("' +
        CANARY +
        ' " + c.pid + "\\n")';
      const started = Date.now();
      const result = await runInvocation(node(script), {
        signal: new AbortController().signal,
        scrubValues: [],
      });
      expect(Date.now() - started).toBeLessThan(10_000);
      const [canary, pid] = result.stdout.trim().split(' ');
      expect(canary).toBe(CANARY);
      // The background child got the group's SIGTERM.
      const alive = () => {
        try {
          process.kill(Number(pid), 0);
          return true;
        } catch {
          return false;
        }
      };
      await vi.waitFor(() => expect(alive()).toBe(false), { timeout: 3000 });
    },
    15_000,
  );

  it("reports a program that isn't there as TOOL_NOT_FOUND", async () => {
    const program = `${tmpdir()}/suite-pre-connect-missing-${process.pid}`;
    const error = await rejection(
      runInvocation(node('', [], { program, args: [CANARY] }), {
        signal: new AbortController().signal,
        scrubValues: [],
      }),
    );
    expect(error.code).toBe('TOOL_NOT_FOUND');
    expect(error.message).toBe(`suite-pre-connect-missing-${process.pid} could not be started`);
    expectAbsent(error, [CANARY]);
  });

  it('kills a real process tree on timeout', async () => {
    const started = Date.now();
    const error = await rejection(
      runInvocation(node('setTimeout(() => {}, 20000)', [], { timeoutMs: 300 }), {
        signal: new AbortController().signal,
        scrubValues: [],
      }),
    );
    expect(error.code).toBe('TIMEOUT');
    expect(Date.now() - started).toBeLessThan(10_000);
  });
});

// WP 5.19 (plan §1.3, approval change 7): the cloud tools' one-shots reuse the runner with their own cap and phase.
describe('runInvocation: outputCap and phase', () => {
  function run(options: { outputCap?: number; phase?: 'tunnel' | 'token' }) {
    const { child, spawn } = fakeSpawn();
    const controller = new AbortController();
    const result = runInvocation(invocation(), {
      spawn,
      kill: vi.fn(),
      signal: controller.signal,
      scrubValues: [],
      baseEnv: {},
      ...options,
    });
    return { child, result, controller };
  }

  it('accepts stdout up to outputCap and fails past it, naming the cap', async () => {
    const big = run({ outputCap: 4 * OUTPUT_CAP });
    big.child.stdout.write('a'.repeat(4 * OUTPUT_CAP));
    big.child.finish(0);
    expect((await big.result).stdout).toHaveLength(4 * OUTPUT_CAP);

    const small = run({ outputCap: 10 });
    small.child.stdout.write('a'.repeat(11));
    const error = await rejection(small.result);
    expect(error.code).toBe('TOOL_FAILED');
    expect(error.message).toBe('aws printed more than 10 bytes');
    expect(error.data).toMatchObject({ reason: 'outputCap' });
  });

  it("gives each error the phase it's given", async () => {
    const failed = run({ phase: 'tunnel' });
    failed.child.finish(254);
    expect((await rejection(failed.result)).data).toEqual({ phase: 'tunnel', exitCode: 254 });

    const cancelled = run({ phase: 'token' });
    cancelled.controller.abort();
    const error = await rejection(cancelled.result);
    expect(error).toMatchObject({ code: 'CANCELLED', data: { phase: 'token' } });
    expect(error.message).toBe('aws was cancelled');

    const tooMuch = run({ phase: 'token', outputCap: 1 });
    tooMuch.child.stdout.write('ab');
    expect((await rejection(tooMuch.result)).data).toMatchObject({ phase: 'token' });
  });

  it('keeps 64 kB and preConnect without them', async () => {
    const { child, result } = run({});
    child.stdout.write('a'.repeat(OUTPUT_CAP + 1));
    const error = await rejection(result);
    expect(error.message).toBe('aws printed more than 64 kB');
    expect(error.data).toMatchObject({ phase: 'preConnect' });
  });

  it('times out with the phase and without the pre-connect hint', async () => {
    vi.useFakeTimers();
    const { result } = run({ phase: 'tunnel' });
    const outcome = rejection(result);
    await vi.advanceTimersByTimeAsync(30_000);
    const error = await outcome;
    expect(error).toMatchObject({ code: 'TIMEOUT', data: { phase: 'tunnel' } });
    expect(error.hint).toBeUndefined();
  });
});
