import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough, Readable, Writable } from 'node:stream';

import type { SshExecResult, SshProcess, SshSession } from '@suite/ssh';
import { describe, expect, it, vi } from 'vitest';

import { deployMetaDir, deployRunDir } from '#core/applets/deploy/runner/layout';
import { readScript } from '#core/applets/deploy/runner/read';
import { CANCEL_GRACE_MS, createDeployRunner } from '#core/applets/deploy/runner/runner';
import type { StageEvent, StageScript } from '#core/applets/deploy/runner/types';
import { localSession } from './local-shell';

// Deploy applet design §3.4 and §3.7: the commands the runner sends, against a scripted session.

const MARKER = '0123456789abcdef0123456789abcdef';
const PATH = '/srv/deploy/shop';
const RUN = `${deployMetaDir(PATH, 'releases')}/runs/d1`;
/** The script strategy's run folder, in the checkout's .git. */
const SCRIPT_RUN = `${deployMetaDir(PATH, 'script')}/runs/d2`;
const at = '2026-10-20T10:42:12.123Z';
const frame = (json: unknown) => `\u001e${MARKER}\u001f${JSON.stringify(json)}\n`;
const ok = { result: 'ok', failedStep: null, exitCode: null, revertedTo: null, live: false };

const script: StageScript = {
  stage: 'prepare',
  deployId: 'd1',
  runDir: RUN,
  path: PATH,
  metaDir: deployMetaDir(PATH, 'releases'),
  marker: MARKER,
  text: '#!/usr/bin/env bash\necho hi\n',
};
const scriptStage: StageScript = {
  ...script,
  stage: 'script',
  deployId: 'd2',
  runDir: SCRIPT_RUN,
  metaDir: deployMetaDir(PATH, 'script'),
};

/** The script inside `bash -c '<script>'`, unquoted. */
const inner = (command: string): string => {
  const match = /^bash -c '([\s\S]*)'$/.exec(command);
  if (match === null) throw new Error(`not a bash -c command: ${command}`);
  return (match[1] ?? '').replaceAll(`'\\''`, `'`);
};

interface FakeProcess extends SshProcess {
  stdoutStream: PassThrough;
  written: string;
  finish(code: number | null): void;
}

function fakeProcess(): FakeProcess {
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  let resolveExit: (value: { code: number | null; signal: string | null }) => void = () => undefined;
  const exited = new Promise<{ code: number | null; signal: string | null }>(
    (resolve) => (resolveExit = resolve),
  );
  const proc: FakeProcess = {
    written: '',
    stdin: new Writable({
      write(chunk: Buffer, _encoding, done) {
        proc.written += chunk.toString('utf8');
        done();
      },
    }),
    stdout,
    stderr,
    stdoutStream: stdout,
    exited,
    kill: vi.fn(() => {
      stdout.end();
      resolveExit({ code: null, signal: 'KILL' });
    }),
    finish(code) {
      stdout.end();
      stderr.end();
      resolveExit({ code, signal: null });
    },
  };
  return proc;
}

/** A session whose exec answers come from `exec`, and whose spawned processes are handed to `onSpawn`. */
function session(handlers: {
  exec: (script: string) => Partial<SshExecResult>;
  onSpawn: (script: string, proc: FakeProcess) => void;
}) {
  const execs: string[] = [];
  const spawns: string[] = [];
  const fake: SshSession = {
    exec: (command) => {
      const body = inner(command);
      execs.push(body);
      return Promise.resolve({ stdout: '', stderr: '', code: 0, ...handlers.exec(body) });
    },
    spawn: (command) => {
      const body = inner(command);
      spawns.push(body);
      const proc = fakeProcess();
      queueMicrotask(() => handlers.onSpawn(body, proc));
      return Promise.resolve(proc);
    },
    close: () => Promise.resolve(),
  };
  return { fake, execs, spawns };
}

async function collect(events: AsyncIterable<StageEvent>): Promise<StageEvent[]> {
  const all: StageEvent[] = [];
  for await (const event of events) all.push(event);
  return all;
}

describe('the deploy runner', () => {
  it('uploads the script and marker over stdin, starts it detached and follows the log to its stage event', async () => {
    let uploaded = '';
    const { fake, execs, spawns } = session({
      exec: (body) => (body.includes('setsid nohup bash') ? { stdout: '0\n4242\n' } : {}),
      onSpawn: (body, proc) => {
        if (body.includes('cat >')) {
          proc.stdin.on('finish', () => {
            uploaded = proc.written;
            proc.finish(0);
          });
          return;
        }
        proc.stdoutStream.write(frame({ type: 'step', id: 'lock', state: 'running', at, exitCode: null }));
        proc.stdoutStream.write('locking\n');
        proc.stdoutStream.write(frame({ type: 'stage', outcome: ok }));
      },
    });
    const handle = await createDeployRunner().start({ session: fake, script });
    expect(handle.pid).toBe(4242);
    expect(uploaded).toBe(script.text);
    expect(spawns[0]).toBe(
      `mkdir -p -- '${RUN}' && chmod 700 '${RUN}' && umask 077 && printf '%s\\n' '${MARKER}' > '${RUN}/prepare.marker' && cat > '${RUN}/prepare.sh'`,
    );
    expect(execs[0]).toContain(`cd -- '${PATH}' && rm -f -- '${RUN}/prepare.status' '${RUN}/prepare.pid'`);
    expect(execs[0]).toContain(`(setsid nohup bash '${RUN}/prepare.sh' </dev/null >>'${RUN}/log' 2>&1 &)`);
    const events = await collect(handle.events);
    expect(spawns[1]).toBe(`exec tail -c +'1' -s 0.5 -F --pid='4242' -- '${RUN}/log'`);
    expect(events.map((event) => event.type)).toEqual(['step', 'output', 'stage']);
    expect(handle.offset()).toBeGreaterThan(0);
  });

  it('streams an upload’s archive into its run folder over stdin (deploy Phase 2 plan PR 18)', async () => {
    const { fake, spawns, execs } = session({
      exec: () => ({}),
      onSpawn: (_body, proc) => proc.stdin.on('finish', () => proc.finish(0)),
    });
    let sent = '';
    await createDeployRunner().uploadArchive({
      session: fake,
      runDir: RUN,
      archive: Readable.from([Buffer.from('tar '), Buffer.from('bytes')]),
    });
    expect(spawns).toEqual([
      `umask 077 && mkdir -p -- '${RUN}' && chmod 700 '${RUN}' && cat > '${RUN}/release.tar'`,
    ]);
    expect(execs).toEqual([]);
    // What reached the Server's stdin, byte for byte.
    const again = session({
      exec: () => ({}),
      onSpawn: (_body, proc) =>
        proc.stdin.on('finish', () => {
          sent = proc.written;
          proc.finish(0);
        }),
    });
    await createDeployRunner().uploadArchive({
      session: again.fake,
      runDir: RUN,
      archive: Readable.from([Buffer.from('tar bytes')]),
    });
    expect(sent).toBe('tar bytes');
  });

  it('removes the run folder when an upload fails: the Server refused, or the archive was refused', async () => {
    const failing = session({
      exec: () => ({}),
      onSpawn: (_body, proc) => proc.stdin.on('finish', () => proc.finish(1)),
    });
    await expect(
      createDeployRunner().uploadArchive({
        session: failing.fake,
        runDir: RUN,
        archive: Readable.from(['x']),
      }),
    ).rejects.toMatchObject({ code: 'TOOL_FAILED' });
    expect(failing.execs).toEqual([`rm -rf -- '${RUN}'`]);
    const refusedArchive = new Readable({
      read() {
        this.destroy(
          Object.assign(new Error('The archive has a member outside the release'), { code: 'INVALID_INPUT' }),
        );
      },
    });
    const killed = session({ exec: () => ({}), onSpawn: () => undefined });
    await expect(
      createDeployRunner().uploadArchive({ session: killed.fake, runDir: RUN, archive: refusedArchive }),
    ).rejects.toThrow(/outside the release/);
    expect(killed.execs).toEqual([`rm -rf -- '${RUN}'`]);
    // The security review of #299: a cancel stops an upload that is still going, and says so.
    const controller = new AbortController();
    const endless = new Readable({ read() {} });
    const cancelled = session({ exec: () => ({}), onSpawn: () => undefined });
    const uploading = createDeployRunner().uploadArchive({
      session: cancelled.fake,
      runDir: RUN,
      archive: endless,
      signal: controller.signal,
    });
    controller.abort();
    endless.destroy(new Error('aborted'));
    await expect(uploading).rejects.toMatchObject({ code: 'CANCELLED' });
    expect(cancelled.execs).toEqual([`rm -rf -- '${RUN}'`]);
    // Only a run folder takes an archive.
    await expect(
      createDeployRunner().uploadArchive({
        session: killed.fake,
        runDir: `${PATH}/releases/x`,
        archive: Readable.from(['x']),
      }),
    ).rejects.toThrow(/run folder/);
  });

  it('writes a script stage only into the checkout’s existing .git, and never creates one', async () => {
    const { fake, spawns, execs } = session({
      exec: () => ({}),
      onSpawn: (_body, proc) => proc.stdin.on('finish', () => proc.finish(3)),
    });
    const started = createDeployRunner().start({ session: fake, script: scriptStage });
    await expect(started).rejects.toMatchObject({ code: 'TOOL_FAILED' });
    await expect(started).rejects.toThrow(`${PATH} is not a git checkout`);
    expect(
      spawns[0]?.startsWith(
        `[ -d '${PATH}/.git' ] && [ ! -L '${PATH}/.git' ] || exit 3; mkdir -p -- '${SCRIPT_RUN}' && `,
      ),
    ).toBe(true);
    expect(execs).toEqual([]);
  });

  it('reads the status file when the log ends without a stage event', async () => {
    const { fake } = session({
      exec: (body) =>
        body.includes('setsid')
          ? { stdout: '0\n7\n' }
          : body.includes('prepare.status')
            ? { stdout: JSON.stringify(ok) }
            : {},
      onSpawn: (body, proc) => {
        if (body.includes('cat >')) proc.stdin.on('finish', () => proc.finish(0));
        else {
          proc.stdoutStream.write('last words');
          proc.finish(0);
        }
      },
    });
    const handle = await createDeployRunner().start({ session: fake, script });
    const events = await collect(handle.events);
    expect(events).toEqual([
      { type: 'output', stepId: null, text: 'last words' },
      { type: 'stage', outcome: ok },
    ]);
  });

  it('reports a dropped connection as retryable, to attach at offset()', async () => {
    const { fake } = session({
      exec: (body) => (body.includes('setsid') ? { stdout: '0\n7\n' } : {}),
      onSpawn: (body, proc) => {
        if (body.includes('cat >')) proc.stdin.on('finish', () => proc.finish(0));
        else {
          proc.stdoutStream.write('one line\n');
          proc.finish(null);
        }
      },
    });
    const handle = await createDeployRunner().start({ session: fake, script });
    await expect(collect(handle.events)).rejects.toMatchObject({ code: 'CONNECTION_LOST', retryable: true });
    expect(handle.offset()).toBe('one line\n'.length);
  });

  it('attaches with the marker and pid the server kept, from the given offset', async () => {
    const { fake, spawns } = session({
      exec: (body) => (body.includes('prepare.marker') ? { stdout: `${MARKER}\n99\nours\n` } : {}),
      onSpawn: (_body, proc) => proc.stdoutStream.write(frame({ type: 'stage', outcome: ok })),
    });
    const handle = await createDeployRunner().attach({
      session: fake,
      runDir: RUN,
      stage: 'prepare',
      fromOffset: 120,
    });
    expect(handle.pid).toBe(99);
    expect((await collect(handle.events)).at(-1)).toEqual({ type: 'stage', outcome: ok });
    expect(spawns[0]).toBe(`exec tail -c +'121' -s 0.5 -F --pid='99' -- '${RUN}/log'`);
    expect(handle.offset()).toBe(120 + Buffer.byteLength(frame({ type: 'stage', outcome: ok })));
  });

  it('follows an activate stage from the log size at its launch, so prepare is not read again', async () => {
    const { fake, spawns } = session({
      exec: (body) => (body.includes('setsid') ? { stdout: '5120\n4242\n' } : {}),
      onSpawn: (body, proc) => {
        if (body.includes('cat >')) proc.stdin.on('finish', () => proc.finish(0));
        else proc.stdoutStream.write(frame({ type: 'stage', outcome: ok }));
      },
    });
    const handle = await createDeployRunner().start({
      session: fake,
      script: { ...script, stage: 'activate' },
    });
    await collect(handle.events);
    expect(spawns[1]).toBe(`exec tail -c +'5121' -s 0.5 -F --pid='4242' -- '${RUN}/log'`);
  });

  it('reads a re-attached stage to the end without following a pid that is no longer its script', async () => {
    const { fake, spawns } = session({
      exec: (body) => (body.includes('prepare.marker') ? { stdout: `${MARKER}\n99\n` } : {}),
      onSpawn: (_body, proc) => {
        proc.stdoutStream.write(frame({ type: 'stage', outcome: ok }));
        proc.finish(0);
      },
    });
    const handle = await createDeployRunner().attach({
      session: fake,
      runDir: RUN,
      stage: 'prepare',
      fromOffset: 7,
    });
    await collect(handle.events);
    expect(spawns[0]).toBe(`exec tail -c +'8' -- '${RUN}/log'`);
  });

  it('attaches to a script stage in the checkout’s .git, and to a releases run folder only for its stages', async () => {
    const { fake, spawns } = session({
      exec: (body) => (body.includes('script.marker') ? { stdout: `${MARKER}\n99\n` } : {}),
      onSpawn: (_body, proc) => {
        proc.stdoutStream.write(frame({ type: 'stage', outcome: ok }));
        proc.finish(0);
      },
    });
    const runner = createDeployRunner();
    await collect(
      (await runner.attach({ session: fake, runDir: SCRIPT_RUN, stage: 'script', fromOffset: 0 })).events,
    );
    expect(spawns[0]).toBe(`exec tail -c +'1' -- '${SCRIPT_RUN}/log'`);
    await expect(
      runner.attach({ session: fake, runDir: RUN, stage: 'script', fromOffset: 0 }),
    ).rejects.toThrow(/run folder/);
  });

  it('refuses a recorded pid of 1 or less', async () => {
    const { fake } = session({ exec: () => ({ stdout: `${MARKER}\n1\nours\n` }), onSpawn: () => undefined });
    await expect(
      createDeployRunner().attach({ session: fake, runDir: RUN, stage: 'prepare', fromOffset: 0 }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('refuses to attach to a stage the server has no record of', async () => {
    const { fake } = session({ exec: () => ({ stdout: '' }), onSpawn: () => undefined });
    await expect(
      createDeployRunner().attach({ session: fake, runDir: RUN, stage: 'activate', fromOffset: 0 }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(
      createDeployRunner().attach({
        session: fake,
        runDir: '/srv/deploy/shop/runs/../x',
        stage: 'activate',
        fromOffset: 0,
      }),
    ).rejects.toThrow(/run folder/);
  });

  it('cancels with TERM to the process group and stops there when the trap writes the status', async () => {
    let terminated = false;
    const { fake, execs } = session({
      exec: (body) => {
        if (body.includes('setsid')) return { stdout: '0\n4242\n' };
        if (body.includes('kill -TERM')) terminated = true;
        if (body.includes('prepare.status') && terminated)
          return { stdout: JSON.stringify({ ...ok, result: 'cancelled' }) };
        return {};
      },
      onSpawn: (body, proc) => {
        if (body.includes('cat >')) proc.stdin.on('finish', () => proc.finish(0));
      },
    });
    const handle = await createDeployRunner().start({ session: fake, script });
    await handle.cancel();
    // Only while the pid is still the stage's script.
    expect(execs).toContain(
      `S='${RUN}/prepare.sh'; case "$(ps -o args= -p '4242' 2>/dev/null)" in *"$S"*) kill -TERM -- '-4242' 2>/dev/null ;; esac; true`,
    );
    expect(execs.some((body) => body.includes('kill -KILL'))).toBe(false);
  });

  it('sends KILL after the grace period, then cleans up and records the cancel itself', async () => {
    vi.useFakeTimers();
    try {
      const { fake, execs } = session({
        exec: (body) => (body.includes('setsid') ? { stdout: '0\n4242\n' } : {}),
        onSpawn: (body, proc) => {
          if (body.includes('cat >')) proc.stdin.on('finish', () => proc.finish(0));
        },
      });
      const handle = await createDeployRunner().start({ session: fake, script });
      const cancelled = handle.cancel();
      await vi.advanceTimersByTimeAsync(CANCEL_GRACE_MS + 1000);
      await cancelled;
      expect(
        execs.some((body) => body.includes(`kill -KILL -- '-4242'`) && body.includes('ps -o args=')),
      ).toBe(true);
      const cleanup = execs.find((body) => body.includes('rm -rf -- "$M/lock"'));
      // A prepare's release may be unknown to this follower: the cleanup finds it by its metadata.
      expect(cleanup).toContain('grep -qF -- "\\"deployId\\":\\"$D\\"" "$f"');
      expect(cleanup).toContain(`D='d1'`);
      const record = execs.at(-1) ?? '';
      expect(record).toContain(`> '${RUN}/prepare.status'`);
      expect(record).toContain('"result":"cancelled"');
    } finally {
      vi.useRealTimers();
    }
  });

  it('reads server state and cleans up with quoted, validated values only', async () => {
    const { fake, execs } = session({ exec: () => ({ stdout: '' }), onSpawn: () => undefined });
    const runner = createDeployRunner();
    expect(await runner.read({ session: fake, path: PATH, strategy: 'releases' })).toEqual({
      current: null,
      releases: [],
      lock: null,
      otherLock: null,
      history: [],
    });
    expect(execs[0]).toContain(`P='${PATH}'`);
    await runner.cleanup({
      session: fake,
      path: PATH,
      strategy: 'releases',
      deployId: 'd1',
      releaseId: '20261020-104212-a1b2c3d',
    });
    expect(execs[1]).toContain(`R='20261020-104212-a1b2c3d'`);
    expect(execs[1]).toContain(`M='${deployMetaDir(PATH, 'releases')}'`);
    await expect(
      runner.cleanup({ session: fake, path: PATH, strategy: 'releases', deployId: 'd1', releaseId: '../..' }),
    ).rejects.toThrow();
    await expect(
      runner.cleanup({ session: fake, path: '/', strategy: 'releases', deployId: 'd1', releaseId: null }),
    ).rejects.toThrow();
    await expect(runner.read({ session: fake, path: '/srv/x/../y', strategy: 'releases' })).rejects.toThrow();
  });

  it('reads and cleans up the script strategy’s metadata folder in the checkout’s .git', async () => {
    const { fake, execs } = session({ exec: () => ({ stdout: '' }), onSpawn: () => undefined });
    const runner = createDeployRunner();
    await runner.read({ session: fake, path: PATH, strategy: 'script' });
    await runner.cleanup({ session: fake, path: PATH, strategy: 'script', deployId: 'd2', releaseId: null });
    expect(deployMetaDir(PATH, 'script').startsWith(`${PATH}/.git/.`)).toBe(true);
    for (const body of execs) expect(body).toContain(`M='${deployMetaDir(PATH, 'script')}'`);
  });

  it('builds the read script with the path and marker quoted', () => {
    const text = readScript("/srv/deploy/it's", 'releases', MARKER);
    expect(text).toContain(`P='/srv/deploy/it'\\''s'`);
    expect(text).toContain(`K='${MARKER}'`);
  });
});

describe.skipIf(process.platform === 'win32')('cleanup with the local shell', () => {
  it('never writes a script stage through a .git that is a link, and writes one into a plain .git', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'suite-deploy-runner-'));
    try {
      const app = path.join(root, 'app');
      const elsewhere = path.join(root, 'elsewhere');
      mkdirSync(app);
      mkdirSync(elsewhere);
      symlinkSync(elsewhere, path.join(app, '.git'));
      const stageAt: StageScript = {
        ...scriptStage,
        path: app,
        runDir: deployRunDir(app, 'script', 'd2'),
        metaDir: deployMetaDir(app, 'script'),
      };
      // The upload runs with the local bash; nothing answers the launch.
      const { fake } = session({
        exec: () => ({}),
        onSpawn: (body, proc) =>
          proc.stdin.on('finish', () =>
            proc.finish(spawnSync('bash', ['-c', body], { input: proc.written }).status),
          ),
      });
      const runner = createDeployRunner();
      await expect(runner.start({ session: fake, script: stageAt })).rejects.toThrow(
        `${app} is not a git checkout`,
      );
      expect(readdirSync(elsewhere)).toEqual([]);
      rmSync(path.join(app, '.git'));
      mkdirSync(path.join(app, '.git'));
      await expect(runner.start({ session: fake, script: stageAt })).rejects.toThrow('did not start');
      expect(readFileSync(path.join(stageAt.runDir, 'script.sh'), 'utf8')).toBe(stageAt.text);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('breaks a lock and removes its release only while the lock is still the one expected', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'suite-deploy-runner-'));
    try {
      const app = path.join(root, 'app');
      const lockDir = path.join(deployMetaDir(app, 'releases'), 'lock');
      const releaseId = '20261020-104212-a1b2c3d';
      const release = path.join(app, 'releases', releaseId);
      mkdirSync(lockDir, { recursive: true });
      mkdirSync(release, { recursive: true });
      const owner = (state: string, since: string) =>
        writeFileSync(
          path.join(lockDir, 'owner.json'),
          `{"deployId":"d1","by":"Ben","state":"${state}","pid":7,"since":"${since}","releaseId":"${releaseId}"}\n`,
        );
      const runner = createDeployRunner();
      const input = {
        session: localSession(),
        path: app,
        strategy: 'releases' as const,
        deployId: 'd1',
        releaseId,
        lock: { state: 'prepared' as const, since: '2026-10-20T10:00:00.000Z' },
      };
      // Approved meanwhile: the activate rewrote the lock.
      owner('activating', '2026-10-20T10:45:00.000Z');
      expect(await runner.cleanup(input)).toBe(false);
      owner('prepared', '2026-10-20T10:05:00.000Z');
      expect(await runner.cleanup(input)).toBe(false);
      expect(existsSync(lockDir) && existsSync(release)).toBe(true);
      owner('prepared', '2026-10-20T10:00:00.000Z');
      expect(await runner.cleanup(input)).toBe(true);
      expect(existsSync(lockDir) || existsSync(release)).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
