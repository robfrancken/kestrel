import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { localRunner } from '#core/applets/code/runners/local';
import { shellQuote, type RunContext, type RunnerProcess } from '#core/applets/code/runners/types';
import { runtimeClaimed } from '#core/runtimes';

import { NO_PHP_NOTICE, usablePhp } from './php';

// The local runner (run-code design §3.3) with the real php; skipped without it.

const php = usablePhp();
if (php === null) console.warn(`local-runner.test.ts: ${NO_PHP_NOTICE}, so these tests are skipped`);

const ctx: RunContext = {
  interpreter: 'php',
  interpreterArgs: ['-d', 'display_errors=stderr'],
  pidToken: 'ab',
  timeoutSeconds: 30,
  origin: { id: 1 } as never,
  signal: new AbortController().signal,
};

const collect = (stream: NodeJS.ReadableStream): Promise<string> =>
  new Promise((resolve) => {
    let text = '';
    stream.on('data', (chunk: Buffer) => (text += chunk.toString()));
    stream.on('end', () => resolve(text));
  });

let dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  dirs = [];
});
const folder = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'suite-local-runner-'));
  dirs.push(dir);
  return dir;
};

const start = (code: string, cwd = folder()): Promise<RunnerProcess> =>
  localRunner.start({ kind: 'local', binary: php ?? 'php', cwd }, ctx).then((process) => {
    process.stdin.end(code);
    return process;
  });

describe.skipIf(php === null)('local runner', () => {
  it('streams stdout and stderr and reports the exit code, in the given folder', async () => {
    const cwd = folder();
    const process = await start('<?php echo getcwd(); fwrite(STDERR, "warn"); exit(3);', cwd);
    const [out, err, exited] = await Promise.all([
      collect(process.stdout),
      collect(process.stderr),
      process.exited,
    ]);
    expect(out).toBe(execFileSync(php ?? 'php', ['-r', `echo realpath('${cwd}');`], { encoding: 'utf8' }));
    expect(err).toBe('warn');
    expect(exited).toEqual({ code: 3, signal: null });
  });

  // Local sites design §6.3: a site's run gets the environment the site's resolver built (its PHP first on PATH).
  it("runs with the target's environment when it has one", async () => {
    const process = await localRunner.start(
      { kind: 'local', binary: php ?? 'php', cwd: folder(), env: { SUITE_SITE_TEST: 'feature-x' } },
      ctx,
    );
    process.stdin.end(
      '<?php echo getenv("SUITE_SITE_TEST"), "|", getenv("HOME") === false ? "none" : "set";',
    );
    const [out] = await Promise.all([collect(process.stdout), process.exited]);
    expect(out).toBe('feature-x|none');
  });

  it('reports phpNotFound for a binary that does not exist', async () => {
    await expect(
      localRunner.start({ kind: 'local', binary: '/no/such/php', cwd: folder() }, ctx),
    ).rejects.toMatchObject({ status: 'phpNotFound' });
  });

  it('kills the whole process tree, grandchildren included', async () => {
    const process = await start('<?php exec("sleep 60 > /dev/null 2>&1 &"); echo "ready\\n"; sleep(60);');
    await new Promise<void>((resolve) => process.stdout.once('data', () => resolve()));
    const { pid } = process;
    expect(pid).toBeTypeOf('number');
    const started = Date.now();
    await process.kill();
    expect(Date.now() - started).toBeLessThan(3000);
    expect((await process.exited).signal).not.toBeNull();
    expect(() => globalThis.process.kill(-(pid ?? 0), 0)).toThrow(expect.objectContaining({ code: 'ESRCH' }));
  });
});

// The follow-up to #340: a run claims its binary from start to exit, so a managed PHP isn't removed under it. Node
// stands in for php here: the claim is the runner's, whatever the binary runs.
describe('the runtime claim', () => {
  const node = globalThis.process.execPath;
  const bin = path.dirname(node);

  it('holds the binary’s folder from the start of a run to its exit', async () => {
    const run = await localRunner.start(
      { kind: 'local', binary: node, cwd: folder() },
      { ...ctx, interpreterArgs: [] },
    );
    expect(runtimeClaimed(bin)).toBe(true);
    run.stdin.end('');
    await run.exited;
    expect(runtimeClaimed(bin)).toBe(false);
  });

  it('lets go when the binary does not start', async () => {
    const missing = path.join(folder(), 'bin', 'php');
    await expect(localRunner.start({ kind: 'local', binary: missing, cwd: folder() }, ctx)).rejects.toThrow();
    expect(runtimeClaimed(path.dirname(missing))).toBe(false);
  });
});

// B9: Lerd's wrapper as the binary. A fake one stands in, its `lerd` a shell function, so no real Lerd ever runs; it
// execs Node (for PHP, as above) with what it was given, as Lerd's `podman exec -i -w <folder>` hands it to PHP. The
// script on stdin, the folder and a cancel all reach what runs behind the wrapper.
describe.skipIf(globalThis.process.platform === 'win32')('Lerd’s wrapper as the binary', () => {
  const node = globalThis.process.execPath;
  const wrapper = (): string => {
    const file = path.join(folder(), 'php');
    writeFileSync(file, `#!/bin/sh\nlerd() { shift; exec ${shellQuote(node)} "$@"; }\nlerd php "$@"\n`, {
      mode: 0o755,
    });
    return file;
  };
  const through = (cwd: string) =>
    localRunner.start(
      { kind: 'local', binary: wrapper(), cwd, lerd: { shared: true } },
      { ...ctx, interpreterArgs: [] },
    );

  it('runs the script from stdin in the run’s folder', async () => {
    const cwd = folder();
    const run = await through(cwd);
    run.stdin.end('process.stdout.write(process.cwd()); process.exitCode = 3;');
    const [out, exited] = await Promise.all([collect(run.stdout), run.exited]);
    expect(out).toBe(realpathSync(cwd));
    expect(exited).toEqual({ code: 3, signal: null });
  });

  it('stops what runs behind it on cancel', async () => {
    const run = await through(folder());
    run.stdin.end('console.log("ready"); setInterval(() => undefined, 1000);');
    await new Promise<void>((resolve) => run.stdout.once('data', () => resolve()));
    const started = Date.now();
    await run.kill();
    expect(Date.now() - started).toBeLessThan(3000);
    expect((await run.exited).signal).not.toBeNull();
    expect(() => globalThis.process.kill(-(run.pid ?? 0), 0)).toThrow(
      expect.objectContaining({ code: 'ESRCH' }),
    );
  });
});
