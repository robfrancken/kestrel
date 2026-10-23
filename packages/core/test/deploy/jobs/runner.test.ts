import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough, Writable } from 'node:stream';

import { brand } from '@suite/brand';
import type { SshExecResult, SshProcess, SshSession } from '@suite/ssh';
import { afterAll, describe, expect, it, vi } from 'vitest';

import {
  createJobRunner,
  JOB_CANCEL_GRACE_MS,
  jobFolderGuard,
  jobRunDir,
  type JobHandle,
} from '#core/applets/deploy/jobs/protocol';

// Deploy Phase 2 plan §2 choices 6 and 7, §3.1: a job script started, followed, cancelled and re-attached through the
// detached runner, against a scripted session.

const MARKER = '0123456789abcdef0123456789abcdef';
const RUN = jobRunDir('/home/deploy', 'job_1');
const at = '2026-10-23T09:00:00.000Z';
const frame = (json: unknown, marker = MARKER) => `\u001e${marker}\u001f${JSON.stringify(json)}\n`;
const ok = { result: 'ok', failedStep: null, exitCode: null, reverted: false, reason: null, revert: null };

/** The script inside `bash -c '<script>'`, unquoted. */
const inner = (command: string): string =>
  (/^bash -c '([\s\S]*)'$/.exec(command)?.[1] ?? command).replaceAll(`'\\''`, `'`);

interface FakeProcess extends SshProcess {
  out: PassThrough;
  written: string;
  finish(code: number | null): void;
}

function fakeProcess(): FakeProcess {
  const out = new PassThrough();
  let exit: (value: { code: number | null; signal: string | null }) => void = () => undefined;
  const proc: FakeProcess = {
    written: '',
    out,
    stdin: new Writable({
      write(chunk: Buffer, _encoding, done) {
        proc.written += chunk.toString('utf8');
        done();
      },
    }),
    stdout: out,
    stderr: new PassThrough(),
    exited: new Promise((resolve) => (exit = resolve)),
    kill: vi.fn(() => {
      out.end();
      exit({ code: null, signal: 'KILL' });
    }),
    finish(code) {
      out.end();
      exit({ code, signal: null });
    },
  };
  return proc;
}

/** Exec answers from `exec`; each spawned process goes to `spawn`, which an upload finishes once written. */
function session(
  exec: (script: string) => Partial<SshExecResult>,
  spawn: (script: string, proc: FakeProcess) => void,
) {
  const execs: string[] = [];
  const spawns: string[] = [];
  const uploads: string[] = [];
  const fake: SshSession = {
    exec: (command) => {
      const body = inner(command);
      execs.push(body);
      return Promise.resolve({ stdout: '', stderr: '', code: 0, ...exec(body) });
    },
    spawn: (command) => {
      const body = inner(command);
      spawns.push(body);
      const proc = fakeProcess();
      queueMicrotask(() => {
        if (body.includes('cat >'))
          proc.stdin.on('finish', () => {
            uploads.push(proc.written);
            proc.finish(0);
          });
        else spawn(body, proc);
      });
      return Promise.resolve(proc);
    },
    close: () => Promise.resolve(),
  };
  return { fake, execs, spawns, uploads };
}

async function collect(handle: JobHandle) {
  const events = [];
  for await (const event of handle.events) events.push(event);
  return events;
}

const started = (body: string) => (body.includes('setsid nohup bash') ? { stdout: '0\n4242\n' } : {});

describe('the job runner', () => {
  it('writes job.sh into the job’s run folder in the SSH user’s home, starts it there and follows it to its end', async () => {
    const { fake, execs, spawns, uploads } = session(started, (_body, proc) => {
      proc.out.write(frame({ type: 'step', id: 'lock', state: 'running', at, exitCode: null }));
      proc.out.write('Locked web-1 for changes\n');
      proc.out.write(frame({ type: 'step', id: 'lock', state: 'ok', at, exitCode: 0 }));
      proc.out.write(frame({ type: 'job', outcome: ok }));
    });
    expect(RUN).toBe(`/home/deploy/.${brand.executableName}/jobs/job_1`);
    const handle = await createJobRunner().start({
      session: fake,
      runDir: RUN,
      marker: MARKER,
      text: 'echo hi\n',
    });
    expect(handle.pid).toBe(4242);
    expect(uploads).toEqual(['echo hi\n']);
    expect(spawns[0]).toBe(
      `${jobFolderGuard(RUN)}mkdir -p -- '${RUN}' && chmod 700 '${RUN}' && umask 077 && printf '%s\\n' '${MARKER}' > '${RUN}/job.marker' && cat > '${RUN}/job.sh'`,
    );
    expect(execs[0]).toContain(`cd -- '${RUN}' && rm -f -- '${RUN}/job.status' '${RUN}/job.pid'`);
    expect(execs[0]).toContain(`(setsid nohup bash '${RUN}/job.sh' </dev/null >>'${RUN}/log' 2>&1 &)`);
    expect(await collect(handle)).toEqual([
      { type: 'step', id: 'lock', state: 'running', at, exitCode: null },
      { type: 'output', stepId: 'lock', text: 'Locked web-1 for changes\n' },
      { type: 'step', id: 'lock', state: 'ok', at, exitCode: 0 },
      { type: 'job', outcome: ok },
    ]);
    expect(spawns[1]).toBe(`exec tail -c +'1' -s 0.5 -F --pid='4242' -- '${RUN}/log'`);
  });

  it('refuses to write a job into folders another user could swap (review of #273, B1)', async () => {
    const { fake, execs } = session(started, () => undefined);
    fake.spawn = (command) => {
      const proc = fakeProcess();
      queueMicrotask(() =>
        proc.stdin.on('finish', () => proc.finish(command.includes('[ -O "$d" ]') ? 4 : 0)),
      );
      return Promise.resolve(proc);
    };
    const refused = createJobRunner().start({ session: fake, runDir: RUN, marker: MARKER, text: '' });
    await expect(refused).rejects.toMatchObject({ code: 'TOOL_FAILED' });
    await expect(refused).rejects.toThrow(/link, belongs to another user, or .* can write to/);
    expect(execs).toEqual([]); // nothing launched
  });

  it('guards the run folder’s parents: umask first, no link, owned, not writable by others, a fresh job folder', () => {
    const guard = jobFolderGuard(RUN);
    expect(guard.startsWith('umask 077\n')).toBe(true);
    expect(guard).toContain(
      `H='/home/deploy'; X='/home/deploy/.${brand.executableName}'; J="$X/jobs"; R='${RUN}'`,
    );
    expect(guard).toContain('find -H "$H" -maxdepth 0 \\( -perm -020 -o -perm -002 \\)');
    expect(guard).toContain('if [ -L "$d" ]; then exit 4;');
    expect(guard).toContain('[ -d "$d" ] && [ -O "$d" ] && chmod go-w "$d"');
    expect(guard).toContain('mkdir -m 700 -- "$d"');
    expect(guard).toMatch(/mkdir -m 700 -- "\$R" \|\| exit 4\n$/);
    expect(guard).not.toContain('mkdir -p');
  });

  describe.skipIf(process.platform === 'win32')('the guard, run by bash', () => {
    const homes: string[] = [];
    const home = (mode = 0o750): string => {
      const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'suite-job-home-')));
      chmodSync(dir, mode);
      homes.push(dir);
      return dir;
    };
    const exe = (dir: string) => path.join(dir, `.${brand.executableName}`);
    const guard = (dir: string, jobId = 'job_1') =>
      spawnSync('bash', ['-c', jobFolderGuard(jobRunDir(dir, jobId))], { encoding: 'utf8' }).status;
    const mode = (dir: string) => statSync(dir).mode & 0o777;

    afterAll(() => {
      for (const dir of homes.splice(0)) rmSync(dir, { recursive: true, force: true });
    });

    it('creates the folders 700, and tightens existing ones the user owns', () => {
      const dir = home();
      expect(guard(dir)).toBe(0);
      expect([mode(exe(dir)), mode(path.join(exe(dir), 'jobs')), mode(jobRunDir(dir, 'job_1'))]).toEqual([
        0o700, 0o700, 0o700,
      ]);
      chmodSync(path.join(exe(dir), 'jobs'), 0o775);
      expect(guard(dir, 'job_2')).toBe(0);
      expect(mode(path.join(exe(dir), 'jobs')) & 0o022).toBe(0);
    });

    it('refuses a link, a file, an existing job folder and a home others can write to', () => {
      const linked = home();
      const elsewhere = home();
      symlinkSync(elsewhere, exe(linked));
      expect(guard(linked)).toBe(4);
      expect(existsSync(path.join(elsewhere, 'jobs'))).toBe(false);

      const jobsLink = home();
      mkdirSync(exe(jobsLink), { mode: 0o700 });
      symlinkSync(home(), path.join(exe(jobsLink), 'jobs'));
      expect(guard(jobsLink)).toBe(4);

      const file = home();
      writeFileSync(exe(file), '');
      expect(guard(file)).toBe(4);

      const again = home();
      expect(guard(again)).toBe(0);
      expect(guard(again)).toBe(4); // the same job folder twice: never reused

      expect(guard(home(0o770))).toBe(4);
      expect(guard(home(0o1777))).toBe(4);
    });
  });

  it('refuses a run folder that isn’t a job’s, before it touches the server', async () => {
    const { fake, execs, spawns } = session(started, () => undefined);
    const runner = createJobRunner();
    for (const runDir of [
      '/home/deploy/../etc/x/jobs/job_1',
      '/tmp/job_1',
      `/home/a b/.${brand.executableName}/jobs/j`,
      jobRunDir('/home/deploy', '../x'),
    ])
      await expect(runner.start({ session: fake, runDir, marker: MARKER, text: '' })).rejects.toThrow(
        /run folder/,
      );
    await expect(runner.attach({ session: fake, runDir: '/srv/deploy/shop', fromOffset: 0 })).rejects.toThrow(
      /run folder/,
    );
    expect([...execs, ...spawns]).toEqual([]);
  });

  it('treats a deploy stage’s step and an unknown event as output', async () => {
    const { fake } = session(started, (_body, proc) => {
      proc.out.write(frame({ type: 'step', id: 'fetch', state: 'running', at, exitCode: null }));
      proc.out.write(frame({ type: 'stage', outcome: ok }));
      proc.out.write(frame({ type: 'job', outcome: { ...ok, reason: 'whatever' } }));
      proc.out.write(frame({ type: 'job', outcome: ok }, 'ffffffffffffffffffffffffffffffff'));
      proc.out.write(frame({ type: 'job', outcome: ok }));
    });
    const events = await collect(
      await createJobRunner().start({ session: fake, runDir: RUN, marker: MARKER, text: '' }),
    );
    expect(events.map((event) => event.type)).toEqual(['output', 'job']);
  });

  it('reads job.status when the log ends without its job event, and fails at the running step without one', async () => {
    const reverted = {
      result: 'failed',
      failedStep: 'validate',
      exitCode: 1,
      reverted: true,
      reason: null,
      revert: 'restored',
    };
    const run = async (status: string) => {
      const { fake } = session(
        (body) =>
          body.includes('setsid') ? started(body) : body.includes('job.status') ? { stdout: status } : {},
        (_body, proc) => {
          proc.out.write(frame({ type: 'step', id: 'reload', state: 'running', at, exitCode: null }));
          proc.finish(0);
        },
      );
      return (
        await collect(await createJobRunner().start({ session: fake, runDir: RUN, marker: MARKER, text: '' }))
      ).at(-1);
    };
    expect(await run(JSON.stringify(reverted))).toEqual({ type: 'job', outcome: reverted });
    expect(await run('')).toEqual({
      type: 'job',
      outcome: {
        result: 'failed',
        failedStep: 'reload',
        exitCode: null,
        reverted: false,
        reason: null,
        revert: null,
      },
    });
  });

  it('reports a dropped connection as retryable, to attach at offset()', async () => {
    const { fake } = session(started, (_body, proc) => {
      proc.out.write('one line\n');
      proc.finish(null);
    });
    const handle = await createJobRunner().start({ session: fake, runDir: RUN, marker: MARKER, text: '' });
    await expect(collect(handle)).rejects.toMatchObject({ code: 'CONNECTION_LOST', retryable: true });
    expect(handle.offset()).toBe('one line\n'.length);
  });

  it('attaches with the marker and pid the server kept, and reads a job that ended to the end', async () => {
    const { fake, execs, spawns } = session(
      (body) => (body.includes('job.marker') ? { stdout: `${MARKER}\n99\n` } : {}),
      (_body, proc) => {
        proc.out.write(frame({ type: 'job', outcome: ok }));
        proc.finish(0);
      },
    );
    const handle = await createJobRunner().attach({ session: fake, runDir: RUN, fromOffset: 7 });
    expect(handle.pid).toBe(99);
    expect((await collect(handle)).at(-1)).toEqual({ type: 'job', outcome: ok });
    expect(execs[0]).toContain(`case "$(ps -o args= -p "$p" 2>/dev/null)" in *"$S"*) echo ours ;; esac`);
    expect(spawns[0]).toBe(`exec tail -c +'8' -- '${RUN}/log'`);
    const { fake: none } = session(
      () => ({ stdout: '' }),
      () => undefined,
    );
    await expect(
      createJobRunner().attach({ session: none, runDir: RUN, fromOffset: 0 }),
    ).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('cancels with TERM to the process group, and stops there when the trap writes the status', async () => {
    let terminated = false;
    const { fake, execs } = session(
      (body) => {
        if (body.includes('kill -TERM')) terminated = true;
        if (body.includes('job.status') && terminated)
          return { stdout: JSON.stringify({ ...ok, result: 'cancelled', reverted: true }) };
        return started(body);
      },
      () => undefined,
    );
    const handle = await createJobRunner().start({ session: fake, runDir: RUN, marker: MARKER, text: '' });
    await handle.cancel();
    expect(execs).toContain(
      `S='${RUN}/job.sh'; case "$(ps -o args= -p '4242' 2>/dev/null)" in *"$S"*) kill -TERM -- '-4242' 2>/dev/null ;; esac; true`,
    );
    expect(execs.some((body) => body.includes('kill -KILL'))).toBe(false);
  });

  it('gives the trap its longer grace, then KILLs and records a killed cancel itself', async () => {
    vi.useFakeTimers();
    try {
      const { fake, execs } = session(started, () => undefined);
      const handle = await createJobRunner().start({ session: fake, runDir: RUN, marker: MARKER, text: '' });
      const cancelled = handle.cancel();
      await vi.advanceTimersByTimeAsync(JOB_CANCEL_GRACE_MS - 1000);
      expect(execs.some((body) => body.includes('kill -KILL'))).toBe(false);
      await vi.advanceTimersByTimeAsync(2000);
      await cancelled;
      expect(
        execs.some((body) => body.includes(`kill -KILL -- '-4242'`) && body.includes('ps -o args=')),
      ).toBe(true);
      const record = execs.at(-1) ?? '';
      expect(record).toContain(`> '${RUN}/job.status'`);
      expect(record).toContain('"result":"cancelled"');
      expect(record).toContain('"reason":"killed"');
    } finally {
      vi.useRealTimers();
    }
  });
});
