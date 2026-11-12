import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  DEFAULT_SAFETY_LADDER,
  effectivePolicy,
  ServerChangeSetSchema,
  suiteError,
  type ApprovalRequest,
  type ServerChangeSet,
  type ServerJobStepId,
} from '@suite/contracts';
import type { SshSession } from '@suite/ssh';
import { afterAll, describe, expect, it, vi } from 'vitest';

import { createServerChanges } from '#core/applets/deploy/changes/plan';
import {
  confirmScript,
  GUARD_RETRY_MS,
  guardRetryAfter,
  proveReachable,
} from '#core/applets/deploy/jobs/guard';
import { createServerJobs, type JobStart, type ServerJobsDeps } from '#core/applets/deploy/jobs/jobs';
import {
  jobRunDir,
  toJobEvent,
  type JobEvent,
  type JobHandle,
  type JobOutcome,
} from '#core/applets/deploy/jobs/protocol';
import { createJobRecorder } from '#core/applets/deploy/jobs/records';
import type { OutputEvent } from '#core/applets/deploy/runner/stream';
import { createMemoryStore } from '#core/store/memory';
import type { AppStore } from '#core/store/types';
import { recordingEvents, recordingLogger, windowA } from '../../runtime/fakes';
import { fakeUfw, rule, sha, ufwSession, unwrap } from './firewall-fixtures';

// Applying a firewall change set (deploy Phase 2 plan §3.5, review focus 2): the guard runs again once the change set
// is approved, over a connection opened for it; the job then waits in `guard` while the core proves, from new
// connections only, that this machine still reaches the Server. The revert is cancelled only over a session opened
// after the apply (never the job's own), checked with `ps` first; with no new connection the revert fires and the job
// ends `reverted`; a core that restarts mid-wait re-attaches and proves again.

const draft = {
  name: 'web-1',
  host: 'web-1.example.com',
  port: 22,
  user: 'deploy',
  auth: 'agent',
  keyPath: null,
  jumpHosts: [],
  environment: 'production',
  color: null,
  secretPolicy: 'store',
} as const;

const rejection = (promise: Promise<unknown>) =>
  promise.then(
    () => null,
    (error: unknown) => error,
  );

describe('applying a firewall change set', () => {
  function setup() {
    const store = createMemoryStore();
    const server = store.servers.insert({ ...draft, jumpHosts: [] });
    const fake = fakeUfw();
    const order: string[] = [];
    const approvals: ApprovalRequest[] = [];
    const starts: JobStart[] = [];
    const changes = createServerChanges({
      store,
      projects: { get: (id) => Promise.reject(suiteError('NOT_FOUND', id)) },
      protection: {
        effective: () =>
          Promise.resolve(
            effectivePolicy({
              tag: 'production',
              environment: null,
              personal: DEFAULT_SAFETY_LADDER,
              floor: null,
            }),
          ),
        registerPreview: () => ({ previewId: 'pv1' }),
        requireApproval: (request) => {
          order.push('approve');
          approvals.push(request);
          return Promise.resolve({ approvalId: 'ap1' });
        },
      },
      jobs: {
        start: (input) => {
          order.push('start');
          starts.push(input);
          return Promise.resolve({ jobId: 'job_1' });
        },
      },
      open: () => {
        order.push('open');
        return Promise.resolve(ufwSession(fake));
      },
      by: 'Ada',
    });
    const signal = new AbortController().signal;
    return {
      fake,
      order,
      approvals,
      starts,
      plan: (rules = [rule(), rule({ port: 80, comment: 'http' })]) =>
        changes.plan(server.id, { area: 'firewall', action: 'apply', rules }, windowA, signal),
      apply: (c: ServerChangeSet) => changes.apply(c.changeSetId, c.hash, windowA, signal),
      state: () => changes.state(server.id, windowA, signal),
    };
  }

  it('plans at the provision rung, checks the guard again over a new connection after approval, then arms it', async () => {
    const t = setup();
    const changeSet = await t.plan();
    expect(ServerChangeSetSchema.parse(changeSet)).toEqual(changeSet);
    expect(changeSet).toMatchObject({
      riskClass: 'provision',
      context: { tag: 'production', name: 'web-1' },
      warnings: [],
      operations: [
        {
          kind: 'command',
          argv: ['ufw', 'allow', 'proto', 'tcp', 'from', 'any', 'to', 'any', 'port', '80', 'comment', 'http'],
          sudo: true,
          why: 'firewall',
        },
      ],
    });
    expect(await t.apply(changeSet)).toEqual({ jobId: 'job_1' });
    expect(t.order).toEqual(['open', 'approve', 'open', 'start']);
    expect(t.approvals[0]).toMatchObject({
      riskClass: 'provision',
      previewHash: changeSet.hash,
      atLeast: changeSet.rung.rung,
    });
    const built = t.starts[0]?.build({
      jobId: 'job_1',
      marker: 'fedcba9876543210fedcba9876543210',
      files: {
        runDir: jobRunDir('/home/deploy', 'job_1'),
        script: '',
        marker: '',
        pid: '/home/deploy/x/job.pid',
        status: '/home/deploy/x/job.status',
        log: '',
      },
    });
    expect(built?.steps).toEqual(['lock', 'verify', 'commands', 'guard', 'unlock']);
    expect(built?.text).toContain(`JOB_UFW_HASH=('${sha(t.fake.v4)}' '${sha(t.fake.v6)}')`);
    expect(built?.text).toContain('JOB_GUARD_SECONDS=125');
  });

  it('refuses at apply, with no job started, once this machine reaches the Server from an address the rules drop', async () => {
    const t = setup();
    const changeSet = await t.plan([rule({ from: '192.168.4.0/24' })]);
    expect(changeSet.warnings).toEqual(['sshRestricted']);
    t.fake.ssh = '203.0.113.9 40000 10.0.0.5 22';
    expect(await rejection(t.apply(changeSet))).toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'firewallLockout', address: '203.0.113.9', port: 22 },
    });
    expect(t.order).toEqual(['open', 'approve', 'open']);
    expect(t.starts).toEqual([]);
  });

  it('lists the firewall in the Server’s state', async () => {
    const state = await setup().state();
    expect(state.firewall).toEqual({ active: true, defaultIncoming: 'deny', rules: [rule()] });
  });
});

// ── The job waiting for its guard ─────────────────────────────────────────────────────────────────────────────

const at = '2026-10-24T09:00:00.000Z';
const GUARD = { type: 'guard', deadline: Date.parse(at) / 1000 + 125, seconds: 125, pid: 4321 } as const;

function playedHandle() {
  const queue: (JobEvent | OutputEvent)[] = [];
  let wake: (() => void) | null = null;
  const push = (item: JobEvent | OutputEvent) => {
    queue.push(item);
    wake?.();
  };
  const handle: JobHandle = {
    pid: 999,
    offset: () => 0,
    cancel: () => Promise.resolve(),
    events: (async function* () {
      for (;;) {
        const item = queue.shift();
        if (item === undefined) {
          await new Promise<void>((resolve) => (wake = resolve));
          continue;
        }
        yield item;
        if (item.type === 'job') return;
      }
    })(),
  };
  const step = (id: ServerJobStepId, state: 'running' | 'ok' | 'failed', exitCode: number | null = null) =>
    push({ type: 'step', id, state, at, exitCode });
  return {
    handle,
    step,
    guard: () => push(GUARD),
    /** lock, verify and commands, the revert armed, then the guard step waiting. */
    toGuard: () => {
      for (const id of ['lock', 'verify'] as const) {
        step(id, 'running');
        step(id, 'ok', 0);
      }
      step('commands', 'running');
      push(GUARD);
      step('commands', 'ok', 0);
      step('guard', 'running');
    },
    end: (outcome: JobOutcome) => push({ type: 'job', outcome }),
  };
}

const ok: JobOutcome = {
  result: 'ok',
  failedStep: null,
  exitCode: null,
  reverted: false,
  reason: null,
  revert: null,
};

interface Opened {
  commands: string[];
  /** The user it logged in as when not the record's own (an sshd guard's proof), by key only. */
  as: string | null;
}

function jobsSetup(
  options: {
    store?: AppStore;
    refuse?: () => boolean;
    /** Refuses a login as this other user (a key the new settings don't accept). */
    refuseUser?: (user: string) => boolean;
    request?: ServerChangeSet['request'];
  } = {},
) {
  const store = options.store ?? createMemoryStore();
  const server = store.servers.list()[0] ?? store.servers.insert({ ...draft, jumpHosts: [] });
  const events = recordingEvents();
  const logger = recordingLogger();
  const played: ReturnType<typeof playedHandle>[] = [];
  const opened: Opened[] = [];
  let attempts = 0;
  const play = () => {
    const p = playedHandle();
    played.push(p);
    return Promise.resolve(p.handle);
  };
  const deps: ServerJobsDeps = {
    store,
    events,
    logger,
    record: createJobRecorder({
      timeline: { append: (input) => input as never },
      notifications: { post: (input) => input as never },
      store,
      logger,
    }),
    open: (_serverId, _origin, _signal, login) => {
      attempts += 1;
      if (opened.length > 0 && options.refuse?.())
        return Promise.reject(suiteError('CONNECTION_LOST', 'Connection timed out', { retryable: true }));
      if (login !== undefined && options.refuseUser?.(login.user))
        return Promise.reject(suiteError('SSH_AUTH_FAILED', `Authentication failed for ${login.user}`));
      expect(login === undefined || login.keysOnly).toBe(true);
      const record: Opened = { commands: [], as: login?.user ?? null };
      opened.push(record);
      const session: SshSession = {
        exec: (command) => {
          const script = unwrap(command);
          record.commands.push(script);
          const marker = /K='([0-9a-f]{32})'/.exec(script)?.[1] ?? '';
          return Promise.resolve({ stdout: `\u001e${marker}\u001fconfirmed\n`, stderr: '', code: 0 });
        },
        spawn: () => Promise.reject(new Error('not used')),
        close: () => Promise.resolve(),
      };
      return Promise.resolve(session);
    },
    runner: { start: play, attach: play },
    timing: { changedMs: 0, outputMs: 0 },
    reconnectMs: [1, 1],
    guardRetryMs: 5,
  };
  const jobs = createServerJobs(deps);
  const changeSet: ServerChangeSet = {
    changeSetId: 'cs_1',
    serverId: server.id,
    serverName: 'web-1',
    request: options.request ?? { area: 'firewall', action: 'apply', rules: [rule()] },
    operations: [{ kind: 'command', argv: ['ufw', '--force', 'delete', '2'], sudo: true, why: 'firewall' }],
    riskClass: 'provision',
    rung: { rung: 'typed', source: 'default', team: null },
    context: { tag: 'production', name: 'web-1' },
    hash: 'a'.repeat(64),
    serverReaches: [],
    warnings: [],
    createdAt: at,
    expiresAt: at,
  };
  const start = () =>
    jobs.start(
      {
        changeSet,
        home: '/home/deploy',
        build: () => ({
          text: '#!/usr/bin/env bash\n',
          steps: ['lock', 'verify', 'commands', 'guard', 'unlock'],
        }),
      },
      windowA,
    );
  return { store, events, logger, played, opened, attempts: () => attempts, jobs, start };
}

const confirms = (o: Opened | undefined) => (o?.commands ?? []).filter((c) => c.includes('guard.settled'));

describe('a firewall job waiting for its guard', () => {
  it('reads the revert’s guard event only with bounded numbers', () => {
    expect(toJobEvent(GUARD)).toEqual(GUARD);
    for (const patch of [
      { deadline: 2 ** 53 },
      { deadline: 0 },
      { seconds: 3601 },
      { seconds: 1.5 },
      { pid: 1 },
      { pid: '4321' },
    ])
      expect(toJobEvent({ ...GUARD, ...patch }), JSON.stringify(patch)).toBeNull();
  });

  it('cancels the revert only over a session opened after the apply, never the job’s own', async () => {
    const t = jobsSetup();
    const { jobId } = await t.start();
    expect(t.opened).toHaveLength(1); // the job's own session, opened before any ufw argv
    t.played[0]?.toGuard();
    await vi.waitFor(() => expect(confirms(t.opened[1])).toHaveLength(1));
    const waiting = await t.jobs.get(jobId, windowA);
    expect(waiting).toMatchObject({ state: 'waitingGuard', guardDeadline: '2026-10-24T09:02:05.000Z' });
    expect(
      t.events.of('deploy.job.changed').map((e) => (e.payload as { job: { state: string } }).job.state),
    ).toContain('waitingGuard');
    // The kill comes from the second open(), never the first.
    expect(confirms(t.opened[0])).toEqual([]);
    expect(t.opened[0]?.commands.some((c) => c.includes('kill'))).toBe(false);
    const [script] = confirms(t.opened[1]);
    expect(script).toContain(`R='${jobRunDir('/home/deploy', jobId)}'`);
    expect(script).toContain("P='4321'");
    // The revert's pid is checked with ps before the kill.
    expect(script?.indexOf('ps -o args= -p "$P"')).toBeLessThan(script?.indexOf('kill -TERM') ?? -1);
    t.played[0]?.step('guard', 'ok', 0);
    t.played[0]?.end(ok);
    await vi.waitFor(async () => expect((await t.jobs.get(jobId, windowA)).state).toBe('succeeded'));
    expect((await t.jobs.get(jobId, windowA)).guardDeadline).toBeNull();
    expect(t.opened).toHaveLength(2);
  });

  it('ends `reverted` with `firewallReverted` when no new connection gets through', async () => {
    const t = jobsSetup({ refuse: () => true });
    const { jobId } = await t.start();
    t.played[0]?.toGuard();
    // It keeps trying new connections while the job waits.
    await vi.waitFor(() => expect(t.attempts()).toBeGreaterThan(3));
    expect(t.opened).toHaveLength(1);
    expect(confirms(t.opened[0])).toEqual([]);
    // The revert fires on the Server; the job's own log says so.
    t.played[0]?.step('guard', 'failed', 75);
    t.played[0]?.step('revert', 'running');
    t.played[0]?.step('revert', 'ok', 0);
    t.played[0]?.end({
      result: 'failed',
      failedStep: 'guard',
      exitCode: 75,
      reverted: true,
      reason: 'firewallReverted',
      revert: 'restored',
    });
    await vi.waitFor(async () => expect((await t.jobs.get(jobId, windowA)).state).toBe('reverted'));
    const job = await t.jobs.get(jobId, windowA);
    expect(job).toMatchObject({
      failedStep: 'guard',
      reverted: true,
      error: { code: 'INVALID_INPUT', data: { reason: 'firewallReverted' } },
    });
    expect(job.error?.message).toContain('went back');
  });

  it('says loudly when the revert couldn’t put the rules back', async () => {
    const t = jobsSetup({ refuse: () => true });
    const { jobId } = await t.start();
    t.played[0]?.toGuard();
    t.played[0]?.step('guard', 'failed', 75);
    t.played[0]?.end({
      result: 'failed',
      failedStep: 'guard',
      exitCode: 75,
      reverted: false,
      reason: 'firewallReverted',
      revert: 'restoreFailed',
    });
    await vi.waitFor(async () => expect((await t.jobs.get(jobId, windowA)).state).toBe('failed'));
    const { error } = await t.jobs.get(jobId, windowA);
    expect(error).toMatchObject({ data: { reason: 'firewallReverted' } });
    expect(error?.message).toContain('restoring the files failed');
    expect(error?.hint).toContain('console');
  });

  it('re-attaches after a core restart while it waits, and proves from a new connection', async () => {
    let refusing = true;
    const t = jobsSetup({ refuse: () => refusing });
    const { jobId } = await t.start();
    t.played[0]?.toGuard();
    await vi.waitFor(async () => expect((await t.jobs.get(jobId, windowA)).state).toBe('waitingGuard'));
    t.jobs.closeAll();
    refusing = false;
    const again = jobsSetup({ store: t.store });
    expect(again.store.serverJobs.get(jobId)?.job.state).toBe('detached');
    expect((await again.jobs.get(jobId, windowA)).state).toBe('running');
    expect(again.opened).toHaveLength(1); // the re-attach's session
    // The log replays from byte 0: the guard event, then the guard step still waiting.
    again.played[0]?.toGuard();
    await vi.waitFor(() => expect(confirms(again.opened[1])).toHaveLength(1));
    expect(confirms(again.opened[0])).toEqual([]);
    again.played[0]?.step('guard', 'ok', 0);
    again.played[0]?.end(ok);
    await vi.waitFor(async () => expect((await again.jobs.get(jobId, windowA)).state).toBe('succeeded'));
  });
});

// Deploy Phase 3 plan §3.5: an sshd change stays only once new sessions log in as every user that stays.
describe('an sshd job waiting for its guard', () => {
  const ssh = { area: 'provision', step: 'ssh', user: 'deploy', rootLogin: 'keys' } as const;

  it('proves every kept login from new connections, the deploy user by key, then confirms over the record’s own', async () => {
    const t = jobsSetup({ request: ssh });
    const { jobId } = await t.start();
    t.played[0]?.toGuard();
    await vi.waitFor(() => expect(t.opened.some((o) => confirms(o).length > 0)).toBe(true));
    // The job's own session, then a new one as deploy (keys only), then a new one as the record's own user.
    expect(t.opened.map((o) => o.as)).toEqual([null, 'deploy', null]);
    expect(t.opened[1]?.commands).toEqual([]);
    expect(confirms(t.opened[2])).toHaveLength(1);
    expect(confirms(t.opened[0])).toEqual([]);
    t.played[0]?.step('guard', 'ok', 0);
    t.played[0]?.end(ok);
    await vi.waitFor(async () => expect((await t.jobs.get(jobId, windowA)).state).toBe('succeeded'));
  });

  it('never confirms while one kept login fails, and ends `reverted` with `sshReverted` when the revert fires', async () => {
    const t = jobsSetup({
      request: { area: 'provision', step: 'user', user: 'deploy', keys: [] },
      refuseUser: () => true,
    });
    const { jobId } = await t.start();
    t.played[0]?.toGuard();
    await vi.waitFor(() => expect(t.attempts()).toBeGreaterThan(3));
    expect(t.opened.every((o) => confirms(o).length === 0)).toBe(true);
    t.played[0]?.step('guard', 'failed', 75);
    t.played[0]?.step('revert', 'running');
    t.played[0]?.step('revert', 'ok', 0);
    t.played[0]?.end({
      result: 'failed',
      failedStep: 'guard',
      exitCode: 75,
      reverted: true,
      reason: 'sshReverted',
      revert: 'restored',
    });
    await vi.waitFor(async () => expect((await t.jobs.get(jobId, windowA)).state).toBe('reverted'));
    const job = await t.jobs.get(jobId, windowA);
    expect(job.error).toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'sshReverted' } });
    expect(job.error?.message).toContain('went back as they were');
  });

  it('re-attaches after a core restart while it waits, and proves every login again', async () => {
    let refusing = true;
    const t = jobsSetup({ request: ssh, refuse: () => refusing });
    const { jobId } = await t.start();
    t.played[0]?.toGuard();
    await vi.waitFor(async () => expect((await t.jobs.get(jobId, windowA)).state).toBe('waitingGuard'));
    t.jobs.closeAll();
    refusing = false;
    const again = jobsSetup({ store: t.store, request: ssh });
    expect((await again.jobs.get(jobId, windowA)).state).toBe('running');
    again.played[0]?.toGuard();
    await vi.waitFor(() => expect(again.opened.some((o) => confirms(o).length > 0)).toBe(true));
    expect(again.opened.map((o) => o.as)).toEqual([null, 'deploy', null]);
  });

  it('says what sshd would have used instead, and that nothing was reloaded', async () => {
    const t = jobsSetup({ request: ssh });
    const { jobId } = await t.start();
    t.played[0]?.step('validate', 'failed', 1);
    t.played[0]?.end({
      result: 'failed',
      failedStep: 'validate',
      exitCode: 1,
      reverted: true,
      reason: 'sshdOverridden',
      revert: 'restored',
    });
    await vi.waitFor(async () => expect((await t.jobs.get(jobId, windowA)).state).toBe('reverted'));
    const { error } = await t.jobs.get(jobId, windowA);
    expect(error).toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'sshdOverridden' } });
    expect(error?.message).toContain('nothing was reloaded');
  });
});

// ── Retrying ──────────────────────────────────────────────────────────────────────────────────────────────────

describe('trying new connections', () => {
  it('spaces its tries at 6 s or more, backing off, so ufw’s `limit` on SSH never drops them all', () => {
    const waits: number[] = [];
    for (let last = 0, n = 0; n < 8; n += 1) waits.push((last = guardRetryAfter(last)));
    expect(GUARD_RETRY_MS).toBeGreaterThanOrEqual(6000);
    expect(waits.every((wait) => wait >= 6000)).toBe(true);
    expect(waits.slice(0, 4)).toEqual([6000, 9000, 13_500, 20_000]);
    expect(Math.max(...waits)).toBe(20_000);
    // ufw's `limit` drops a sixth connection from one address within 30 s: at most four tries fit in any 30 s.
    for (let n = 0; n + 4 < waits.length; n += 1)
      expect(waits.slice(n, n + 4).reduce((sum, wait) => sum + wait, 0)).toBeGreaterThan(30_000);
  });

  it('waits that long between tries that fail', async () => {
    const slept: number[] = [];
    let tries = 0;
    const proof = await proveReachable({
      open: () => {
        tries += 1;
        return Promise.reject(new Error('timed out'));
      },
      runDir: jobRunDir('/home/deploy', 'job_1'),
      pid: 4321,
      stopped: () => tries >= 4,
      until: Number.POSITIVE_INFINITY,
      sleep: (ms) => {
        slept.push(ms);
        return Promise.resolve();
      },
    });
    expect(proof).toBe('gaveUp');
    expect(slept).toEqual([6000, 9000, 13_500, 20_000]);
  });
});

// ── The confirm script ────────────────────────────────────────────────────────────────────────────────────────

const root = mkdtempSync(path.join(tmpdir(), 'deploy-guard-'));
const children: ChildProcess[] = [];
afterAll(() => {
  for (const child of children) child.kill('SIGKILL');
  rmSync(root, { recursive: true, force: true });
});
const bin = path.join(root, 'bin');
mkdirSync(bin, { recursive: true });
writeFileSync(
  path.join(bin, 'sudo'),
  '#!/bin/bash\n[ "$1" = -n ] && shift; [ "$1" = -- ] && shift\nexec "$@"\n',
);
chmodSync(path.join(bin, 'sudo'), 0o755);

const MARKER = '0123456789abcdef0123456789abcdef';

function confirm(runDir: string, pid: number): string {
  const result = spawnSync('bash', ['-c', confirmScript(MARKER, runDir, pid)], {
    env: { PATH: `${bin}:/usr/bin:/bin`, HOME: root },
    encoding: 'utf8',
  });
  return result.stdout.split(`\u001e${MARKER}\u001f`)[1]?.trim() ?? '';
}

/** A process in a group of its own, running `argv`. */
function started(argv: string[]): ChildProcess {
  const child = spawn(argv[0] ?? '', argv.slice(1), { detached: true, stdio: 'ignore' });
  children.push(child);
  return child;
}

const exited = (child: ChildProcess) =>
  new Promise<boolean>((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) return resolve(true);
    const timer = setTimeout(() => resolve(false), 2000);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve(true);
    });
  });

describe.runIf(process.platform !== 'win32')('the confirm script', () => {
  it('kills only a process that is still this job’s revert, and settles the guard first', async () => {
    const runDir = jobRunDir(path.join(root, 'home'), 'job_ps');
    mkdirSync(runDir, { recursive: true });
    writeFileSync(path.join(runDir, 'revert.sh'), 'sleep 30\n');
    const other = started(['sleep', '30']);
    const revert = started(['bash', path.join(runDir, 'revert.sh')]);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(confirm(runDir, other.pid ?? 0)).toBe('confirmed');
    expect(await exited(other)).toBe(false);
    // A later try (its answer lost, say) sees its own confirm, and stops the revert.
    expect(confirm(runDir, revert.pid ?? 0)).toBe('confirmed');
    expect(await exited(revert)).toBe(true);
  });

  it('answers `reverted` and changes nothing once the revert settled first', async () => {
    const runDir = jobRunDir(path.join(root, 'home'), 'job_late');
    mkdirSync(path.join(runDir, 'guard.settled'), { recursive: true });
    writeFileSync(path.join(runDir, 'revert.sh'), 'sleep 30\n');
    const revert = started(['bash', path.join(runDir, 'revert.sh')]);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(confirm(runDir, revert.pid ?? 0)).toBe('reverted');
    expect(await exited(revert)).toBe(false);
  });
});
