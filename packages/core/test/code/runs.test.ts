import {
  suiteError,
  type CodeRunEvent,
  type CodeRunLevel,
  type CodeStatusCode,
  type RiskClass,
} from '@suite/contracts';
import { describe, expect, it, vi } from 'vitest';

import { previewHash } from '#core/applets/code/approval';
import type { RunRecord } from '#core/applets/code/records';
import { RunnerStartError } from '#core/applets/code/runners/types';
import { CODE_RUN_LIMITS } from '#core/applets/code/script';
import { targetIdentity, type RunPlan } from '#core/applets/code/targets';
import {
  DELETE_ONE,
  endWith,
  fakeProcess,
  localPlan,
  params,
  PROJECT_PLAN,
  scriptOptions,
  setup,
  signal,
  W1,
  W2,
} from './fake-runs';
import { realLadder, type ConfirmRequest } from './ladder';

// The run manager (run-code design §3.1, §10) with fake runners: event order, outcomes, output, cancel and timeout.

describe('code runs', () => {
  it('answers with the run id before any event, then streams events and finishes last', async () => {
    const t = setup({
      start: () => {
        const process = fakeProcess();
        process.out('early output\n');
        void process.emit({ type: 'status', code: 'started', detail: '8.4.1' });
        void process.emit({ type: 'status', code: 'complete' });
        void process.script.then(() => setTimeout(() => process.exit(0), 20));
        return Promise.resolve(process);
      },
    });
    const { runId } = await t.runs.start(params, W1, signal);
    expect(runId).toMatch(/^run_[0-9a-f-]{36}$/);
    expect(t.sent).toEqual([]);
    const done = await t.finished(runId);
    expect(done).toMatchObject({ outcome: 'ok', php: { version: '8.4.1' } });
    const events = t.eventsOf(runId);
    expect(events.at(-1)).toBe(done);
    expect(events.slice(0, -1)).toEqual([
      { type: 'output', stream: 'stdout', text: 'early output\n' },
      { type: 'status', code: 'started', detail: '8.4.1' },
      { type: 'status', code: 'complete' },
    ]);
    expect(t.sent.every((e) => e.origin === W1)).toBe(true);
  });

  it('pipes the built script with the run options to the runner', async () => {
    const t = setup({ plan: localPlan({ root: '/code/shop', scratchpadName: 'users' }) });
    await t.runs.start({ ...params, rollback: true }, W1, signal);
    const options = await scriptOptions(await t.nextProcess());
    expect(options).toMatchObject({
      root: '/code/shop',
      level: 'dryRun',
      expectWrites: null,
      scratchpadName: 'users',
      timeoutSeconds: 32,
    });
    expect(t.start.mock.calls[0]?.[1]).toMatchObject({
      interpreter: 'php',
      interpreterArgs: ['-d', 'display_errors=stderr'],
      timeoutSeconds: 30,
    });
    expect(t.start.mock.calls[0]?.[1].pidToken).toMatch(/^[0-9a-f]{32}$/);
    expect(t.start.mock.calls[0]?.[1].pidToken).not.toBe(options.marker);
  });

  it.each([
    ['ok', [{ type: 'status', code: 'complete' }], 0],
    [
      'exception',
      [
        {
          type: 'exception',
          class: 'RuntimeException',
          message: 'boom',
          code: '0',
          file: 'code://scratchpad',
          line: 1,
          trace: [],
          previous: [],
        },
        { type: 'status', code: 'complete' },
      ],
      0,
    ],
    ['failed', [{ type: 'status', code: 'vendorMissing' }], 0],
    [
      'failed',
      [
        { type: 'status', code: 'complete' },
        { type: 'status', code: 'bootFailed' },
      ],
      0,
    ],
    ['failed', [], 255],
  ])('finishes %s', async (outcome, events, code) => {
    const t = setup();
    const { runId } = await t.runs.start(params, W1, signal);
    const process = await t.nextProcess();
    for (const event of events) await process.emit(event);
    process.exit(code);
    expect((await t.finished(runId)).outcome).toBe(outcome);
  });

  // 2.83.0 (hunt 7, call 3): the process's exit status goes with finished, so `exit(3);` shows beside "Finished".
  it('sends the exit status with finished: 3 after exit(3), 0 for a normal end, null when cancelled', async () => {
    const ended = async (code: number): Promise<unknown> => {
      const t = setup();
      const { runId } = await t.runs.start(params, W1, signal);
      const process = await t.nextProcess();
      await process.emit({ type: 'status', code: 'started', detail: '8.3.0' });
      await process.emit({ type: 'status', code: 'complete' });
      process.exit(code);
      return t.finished(runId);
    };
    expect(await ended(3)).toMatchObject({ outcome: 'ok', exitCode: 3 });
    expect(await ended(0)).toMatchObject({ outcome: 'ok', exitCode: 0 });
    const t = setup();
    const { runId } = await t.runs.start(params, W1, signal);
    await t.nextProcess();
    await t.runs.cancel(runId, W1);
    expect(await t.finished(runId)).toMatchObject({ outcome: 'cancelled', exitCode: null });
  });

  it('reports phpNotFound when a remote shell exits 127 before PHP started', async () => {
    const t = setup({
      plan: localPlan({ target: { kind: 'server', serverId: 's1', path: '/app' }, php: null }),
    });
    const { runId } = await t.runs.start(params, W1, signal);
    const process = await t.nextProcess();
    process.out('sh: php: not found\n', 'stderr');
    process.exit(127);
    expect(await t.finished(runId)).toMatchObject({ outcome: 'failed', php: null });
    expect(t.eventsOf(runId)).toContainEqual({ type: 'status', code: 'phpNotFound' });
  });

  // B9: through Lerd's wrapper, an exit before PHP started is the wrapper's: a folder its container can't reach, outside
  // the home folder it shares, or else a PHP it couldn't start. PHP's own fatal exit, and the run's exit through a
  // binary, keep their stderr and nothing more.
  it('reports why Lerd’s wrapper failed before PHP started', async () => {
    const lerd = (shared: boolean) =>
      localPlan({
        target: { kind: 'local', binary: '/u/.local/share/lerd/bin/php', cwd: '/srv/shop', lerd: { shared } },
      });
    const cases = [
      {
        plan: lerd(false),
        exit: 126,
        status: { type: 'status', code: 'folderUnreachable', detail: '/srv/shop' },
      },
      { plan: lerd(true), exit: 1, status: { type: 'status', code: 'phpNotFound' } },
      { plan: lerd(false), exit: 255, status: null },
      { plan: localPlan(), exit: 127, status: null },
    ];
    for (const { plan, exit, status } of cases) {
      const t = setup({ plan });
      const { runId } = await t.runs.start(params, W1, signal);
      const process = await t.nextProcess();
      process.out('Error: crun: chdir to `/srv/shop`: No such file or directory\n', 'stderr');
      process.exit(exit);
      expect(await t.finished(runId)).toMatchObject({ outcome: 'failed' });
      const statuses = t.runEventsOf(runId).filter((event) => event.type === 'status');
      expect(statuses, `exit ${exit}`).toEqual(status === null ? [] : [status]);
    }
  });

  it('finishes failed with the status of a target that cannot run, without starting anything', async () => {
    const t = setup({
      plan: localPlan({ target: { kind: 'failed', status: 'targetInvalid', detail: 'noServer' } }),
    });
    const { runId } = await t.runs.start(params, W1, signal);
    expect((await t.finished(runId)).outcome).toBe('failed');
    expect(t.eventsOf(runId)[0]).toEqual({ type: 'status', code: 'targetInvalid', detail: 'noServer' });
    expect(t.start).not.toHaveBeenCalled();
  });

  it('turns a runner start error into its status', async () => {
    const t = setup({
      start: () => Promise.reject(new RunnerStartError('serviceNotRunning', 'laravel.test')),
    });
    const { runId } = await t.runs.start(params, W1, signal);
    expect((await t.finished(runId)).outcome).toBe('failed');
    expect(t.eventsOf(runId)[0]).toEqual({
      type: 'status',
      code: 'serviceNotRunning',
      detail: 'laravel.test',
    });
  });

  it('merges output per stream and keeps stream order', async () => {
    const t = setup();
    const { runId } = await t.runs.start(params, W1, signal);
    const process = await t.nextProcess();
    process.out('a\n');
    process.out('b\n');
    process.out('c\n', 'stderr');
    process.out('d\n');
    await process.emit({ type: 'status', code: 'complete' });
    process.exit(0);
    await t.finished(runId);
    expect(t.eventsOf(runId).slice(0, -1)).toEqual([
      { type: 'output', stream: 'stdout', text: 'a\nb\n' },
      { type: 'output', stream: 'stderr', text: 'c\n' },
      { type: 'output', stream: 'stdout', text: 'd\n' },
      { type: 'status', code: 'complete' },
    ]);
  });

  it('caps output: one truncated status, then output is dropped while the run goes on', async () => {
    const t = setup();
    const { runId } = await t.runs.start(params, W1, signal);
    const process = await t.nextProcess();
    const line = `${'x'.repeat(1023)}\n`;
    for (let i = 0; i < 3 * 1024; i++) process.out(line);
    await process.emit({ type: 'status', code: 'complete' });
    process.exit(0);
    expect((await t.finished(runId)).outcome).toBe('ok');
    const events = t.eventsOf(runId) as CodeRunEvent[];
    const output = events
      .filter((e) => e.type === 'output')
      .reduce((n, e) => n + (e as { text: string }).text.length, 0);
    expect(output).toBeLessThanOrEqual(CODE_RUN_LIMITS.outputBytes);
    expect(output).toBeGreaterThan(CODE_RUN_LIMITS.outputBytes - 1024);
    expect(events.filter((e) => e.type === 'status' && e.code === 'truncated')).toEqual([
      { type: 'status', code: 'truncated', detail: 'output' },
    ]);
    expect(
      events
        .filter((e) => e.type === 'output')
        .every((e) => (e as { text: string }).text.length <= 64 * 1024 + 1024),
    ).toBe(true);
  });

  it('cancels: kills the process and finishes cancelled', async () => {
    const t = setup();
    const { runId } = await t.runs.start(params, W1, signal);
    const process = await t.nextProcess();
    await process.emit({ type: 'status', code: 'started', detail: '8.3.0' });
    await t.runs.cancel(runId, W1);
    expect(process.killed).toBe(true);
    expect((await t.finished(runId)).outcome).toBe('cancelled');
    await expect(t.runs.cancel(runId, W1)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it("refuses to cancel another window's run or an unknown one", async () => {
    const t = setup();
    const { runId } = await t.runs.start(params, W1, signal);
    await t.nextProcess();
    await expect(t.runs.cancel(runId, W2)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(t.runs.cancel('run_nope', W1)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('times out after code.timeoutSeconds', async () => {
    const t = setup();
    t.store.settings.set('code.timeoutSeconds', 1);
    const { runId } = await t.runs.start(params, W1, signal);
    const process = await t.nextProcess();
    await process.emit({ type: 'status', code: 'started', detail: '8.3.0' });
    expect((await t.finished(runId)).outcome).toBe('timeout');
    expect(process.killed).toBe(true);
  });

  it("kills a closed window's runs silently and leaves other windows' runs alone", async () => {
    const t = setup();
    const mine = await t.runs.start(params, W1, signal);
    const first = await t.nextProcess();
    const theirs = await t.runs.start(params, W2, signal);
    const second = await t.nextProcess();
    await first.emit({ type: 'status', code: 'started', detail: '8.3.0' });
    await vi.waitFor(() => expect(t.eventsOf(mine.runId)).toHaveLength(1));
    t.runs.releaseOrigin(W1);
    await vi.waitFor(() => expect(first.killed).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(t.eventsOf(mine.runId)).toHaveLength(1);
    expect(second.killed).toBe(false);
    await second.emit({ type: 'status', code: 'complete' });
    second.exit(0);
    expect((await t.finished(theirs.runId)).outcome).toBe('ok');
  });

  it('kills every run when the core closes', async () => {
    const t = setup();
    await t.runs.start(params, W1, signal);
    await t.runs.start(params, W2, signal);
    const a = await t.nextProcess();
    const b = await t.nextProcess();
    t.runs.closeAll();
    await vi.waitFor(() => expect(a.killed && b.killed).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(t.sent).toEqual([]);
  });

  it('asks the safety ladder before a run on a Project environment; a decline creates no run', async () => {
    const protection = { projectId: 'p1', environmentKey: 'production' };
    const t = setup({
      plan: localPlan({
        protection,
        label: 'shop · Production (server web-1:/app)',
        scratchpadName: 'users',
      }),
      approve: () => Promise.reject(suiteError('PROMPT_CANCELLED', 'run was not confirmed')),
    });
    await expect(t.runs.start(params, W1, signal)).rejects.toMatchObject({ code: 'PROMPT_CANCELLED' });
    expect(t.approve).toHaveBeenCalledWith(
      {
        applet: 'code',
        riskClass: 'write',
        target: 'shop · Production (server web-1:/app)',
        context: protection,
        summary: 'write · User::count()',
      },
      W1,
      signal,
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(t.start).not.toHaveBeenCalled();
    expect(t.sent).toEqual([]);
  });

  it('does not ask for local or global runs', async () => {
    const t = setup();
    await t.runs.start(params, W1, signal);
    expect(t.approve).not.toHaveBeenCalled();
  });
});

// Query-lens design §5.1: the levels the loader gets.
describe('code run levels', () => {
  it('hands a Read-only run to the loader as readOnly', async () => {
    const t = setup();
    await t.runs.start({ code: 'User::count()', level: 'readOnly' }, W1, signal);
    expect(await scriptOptions(await t.nextProcess())).toMatchObject({
      level: 'readOnly',
      expectWrites: null,
    });
  });

  it('runs a Dry run exactly as the rollback flag did, and Write as rollback: false', async () => {
    for (const [level, rollback] of [
      ['dryRun', true],
      ['write', false],
    ] as const) {
      const t = setup({ plan: localPlan({ protection: { projectId: 'p1', environmentKey: 'staging' } }) });
      await t.runs.start({ code: 'User::count()', level }, W1, signal);
      expect(await scriptOptions(await t.nextProcess()), level).toMatchObject({ level });
      await t.runs.start({ code: 'User::count()', rollback }, W1, signal);
      expect(await scriptOptions(await t.nextProcess()), level).toMatchObject({ level });
      expect(t.approve, level).toHaveBeenCalledTimes(2);
    }
  });

  it('makes rollback optional only for the old rollback flag outside a Project', async () => {
    const cases = [
      [{ code: 'x', rollback: true }, localPlan(), true],
      [{ code: 'x', level: 'dryRun' }, localPlan(), false],
      [{ code: 'x', rollback: true }, PROJECT_PLAN({ projectId: 'p1', environmentKey: 'local' }), false],
    ] as const;
    for (const [runParams, plan, rollbackOptional] of cases) {
      const t = setup({ plan });
      await t.runs.start(runParams, W1, signal);
      expect(await scriptOptions(await t.nextProcess())).toMatchObject({ level: 'dryRun', rollbackOptional });
    }
    const t = setup();
    await t.runs.start({ code: 'x', level: 'write' }, W1, signal);
    expect(await scriptOptions(await t.nextProcess())).toMatchObject({ rollbackOptional: false });
  });

  it('finishes failed when a Dry run has nothing to roll back, unless rollback was optional', async () => {
    for (const [runParams, outcome] of [
      [{ code: 'x', level: 'dryRun' }, 'failed'],
      [{ code: 'x', rollback: true }, 'ok'],
    ] as const) {
      const t = setup();
      const { runId } = await t.runs.start(runParams, W1, signal);
      const process = await t.nextProcess();
      await process.emit({ type: 'status', code: 'started', detail: '8.3.0' });
      await process.emit({ type: 'status', code: 'rollbackUnavailable' });
      await process.emit({ type: 'status', code: 'complete' });
      process.exit(0);
      expect((await t.finished(runId)).outcome, outcome).toBe(outcome);
    }
  });
});

// Query-lens design §5.13 as amended (Review Focus 4, the run half), through F3's real requireApproval with the
// default policy: the level picks the class, and a danger finding makes it destructive in a protected environment.
describe('approvals through the safety ladder', () => {
  const CLEAN = 'User::count();';
  const DANGER = 'User::truncate();';
  type Expected = 'none' | 'confirm' | 'typed' | 'PREVIEW_REQUIRED';
  const cases: Array<[CodeRunLevel, string, string, RiskClass, Expected]> = [
    ['readOnly', 'local', CLEAN, 'execute', 'none'],
    ['dryRun', 'local', CLEAN, 'execute', 'none'],
    ['write', 'local', CLEAN, 'write', 'none'],
    ['readOnly', 'local', DANGER, 'execute', 'none'],
    ['write', 'local', DANGER, 'write', 'none'],
    ['readOnly', 'staging', CLEAN, 'execute', 'confirm'],
    ['dryRun', 'staging', CLEAN, 'execute', 'confirm'],
    ['write', 'staging', CLEAN, 'write', 'confirm'],
    ['readOnly', 'staging', DANGER, 'destructive', 'typed'],
    ['dryRun', 'staging', DANGER, 'destructive', 'typed'],
    ['write', 'staging', DANGER, 'destructive', 'typed'],
    ['readOnly', 'production', CLEAN, 'execute', 'confirm'],
    ['dryRun', 'production', CLEAN, 'execute', 'confirm'],
    ['write', 'production', CLEAN, 'write', 'PREVIEW_REQUIRED'],
    ['readOnly', 'production', DANGER, 'destructive', 'typed'],
    ['dryRun', 'production', DANGER, 'destructive', 'typed'],
    ['write', 'production', DANGER, 'destructive', 'typed'],
  ];

  it.each(cases)('%s on %s with %s asks %s → %s', async (level, environment, code, riskClass, expected) => {
    const ladder = realLadder();
    const requireApproval = vi.spyOn(ladder.protection, 'requireApproval');
    const t = setup({ plan: PROJECT_PLAN(ladder.context(environment)), protection: ladder.protection });
    const started: RunRecord[] = [];
    t.runs.records.observe({ started: (record) => started.push(record) });
    const attempt = t.runs.start({ code, level }, W1, signal);
    attempt.catch(() => undefined);
    await vi.waitFor(() => expect(requireApproval).toHaveBeenCalledTimes(1));
    if (expected === 'PREVIEW_REQUIRED') {
      await expect(attempt).rejects.toMatchObject({ code: 'PREVIEW_REQUIRED' });
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(t.start).not.toHaveBeenCalled();
      expect(started).toEqual([]);
    } else {
      const { runId } = await attempt;
      expect(started.map((record) => record.runId)).toEqual([runId]);
      expect(ladder.requests.map((request) => request.rung ?? 'confirm')).toEqual(
        expected === 'none' ? [] : [expected],
      );
      expect(started[0]).toMatchObject({
        level,
        protectedEnvironment: environment !== 'local',
        lintRules: code === DANGER ? ['truncate'] : [],
        approvalId: expect.stringMatching(/^apr_/) as string,
      });
    }
    expect(requireApproval.mock.calls[0]?.[0]).toMatchObject({ applet: 'code', riskClass });
  });

  it('creates no run and starts nothing when the person declines', async () => {
    const ladder = realLadder(() => ({ kind: 'confirm', confirmed: false }));
    const t = setup({ plan: PROJECT_PLAN(ladder.context('staging')), protection: ladder.protection });
    const started: RunRecord[] = [];
    t.runs.records.observe({ started: (record) => started.push(record) });
    await expect(t.runs.start({ code: 'User::count()', level: 'dryRun' }, W1, signal)).rejects.toMatchObject({
      code: 'PROMPT_CANCELLED',
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(t.start).not.toHaveBeenCalled();
    expect(started).toEqual([]);
    expect(t.sent).toEqual([]);
  });

  it('shows the level, the code and the findings in the summary', async () => {
    const ladder = realLadder();
    const t = setup({ plan: PROJECT_PLAN(ladder.context('production')), protection: ladder.protection });
    await t.runs.start({ code: '\nUser::truncate();\nexec("ls");', level: 'readOnly' }, W1, signal);
    expect((ladder.requests[0] as ConfirmRequest).summary).toBe(
      'readOnly · User::truncate(); · lint truncate:2, shell:3',
    );
  });

  it('asks nothing for runs outside a Project, and records no lint for them', async () => {
    const ladder = realLadder();
    const requireApproval = vi.spyOn(ladder.protection, 'requireApproval');
    const t = setup({ protection: ladder.protection });
    const started: RunRecord[] = [];
    t.runs.records.observe({ started: (record) => started.push(record) });
    await t.runs.start({ code: 'User::truncate();', level: 'write' }, W1, signal);
    expect(requireApproval).not.toHaveBeenCalled();
    expect(started[0]).toMatchObject({ context: null, lintRules: [], approvalId: null });
  });
});

describe('run records', () => {
  it('records the run and tells observers its start, every event in order and its finish', async () => {
    const t = setup({ plan: localPlan({ scratchpadName: 'users' }) });
    const seen: string[] = [];
    t.runs.records.observe({
      started: () => {
        throw new Error('observer bug');
      },
    });
    t.runs.records.observe({
      started: (record) => seen.push(`started ${record.level}`),
      event: (_record, event) => seen.push(event.type === 'status' ? event.code : event.type),
      finished: (record) => seen.push(`finished ${record.outcome}`),
    });
    const { runId } = await t.runs.start(
      { code: 'User::count()', level: 'write', scratchpadId: 'pad_1' },
      W1,
      signal,
    );
    await endWith(await t.nextProcess(), [DELETE_ONE]);
    expect((await t.finished(runId)).outcome).toBe('ok');
    expect(seen).toEqual(['started write', 'started', 'writes', 'complete', 'finished ok']);
    expect(t.runs.records.get(runId)).toMatchObject({
      runId,
      level: 'write',
      applyOf: null,
      scratchpad: { source: 'personal', scratchpadId: 'pad_1' },
      scratchpadName: 'users',
      context: null,
      target: { label: 'local', identity: targetIdentity(localPlan()) },
      outcome: 'ok',
      php: '8.3.0',
      writes: [DELETE_ONE],
      rolledBack: false,
      protectionLost: false,
      previewHash: null,
      durationMs: expect.any(Number) as number,
    });
  });

  it('registers the preview of a Dry run in a Project environment that finished ok with writes', async () => {
    const context = { projectId: 'p1', environmentKey: 'production' };
    const t = setup({ plan: PROJECT_PLAN(context) });
    const code = "User::where('id', 3)->delete();";
    const { runId } = await t.runs.start({ code, level: 'dryRun' }, W1, signal);
    await endWith(await t.nextProcess(), [DELETE_ONE], ['rolledBack']);
    await t.finished(runId);
    const hash = previewHash({
      code,
      targetIdentity: targetIdentity(localPlan()) ?? '',
      writes: [DELETE_ONE] as never,
    });
    expect(t.registerPreview).toHaveBeenCalledWith({
      applet: 'code',
      riskClass: 'write',
      target: 'shop · production (local /tmp)',
      payloadHash: hash,
      summary: "dryRun · User::where('id', 3)->delete(); · delete users ×1",
    });
    expect(t.runs.records.get(runId)?.previewHash).toBe(hash);
  });

  it('registers no preview without writes, outside a Project, for a Write run, or without a clean rollback', async () => {
    const context = { projectId: 'p1', environmentKey: 'production' };
    const cases: Array<[RunPlan, CodeRunLevel, unknown[], CodeStatusCode[]]> = [
      [PROJECT_PLAN(context), 'dryRun', [], ['rolledBack']],
      [localPlan(), 'dryRun', [DELETE_ONE], ['rolledBack']],
      [PROJECT_PLAN(context), 'write', [DELETE_ONE], []],
      [PROJECT_PLAN(context), 'dryRun', [DELETE_ONE], []],
      [PROJECT_PLAN(context), 'dryRun', [DELETE_ONE], ['protectionLost', 'rolledBack']],
    ];
    for (const [plan, level, items, statuses] of cases) {
      const t = setup({ plan });
      const { runId } = await t.runs.start({ code: 'x', level }, W1, signal);
      await endWith(await t.nextProcess(), items, statuses);
      await t.finished(runId);
      expect(t.runs.records.get(runId)).toMatchObject({
        rolledBack: statuses.includes('rolledBack'),
        protectionLost: statuses.includes('protectionLost'),
      });
      expect(t.registerPreview).not.toHaveBeenCalled();
      expect(t.runs.records.get(runId)?.previewHash).toBeNull();
    }
  });
});
