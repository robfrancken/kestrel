import { CODE_APPLY_WINDOW_MS, suiteError, type CodeRunEvent, type CodeRunLevel } from '@suite/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { localPlan, PROJECT_PLAN, scriptOptions, setup, signal, W1, type FakeProcess } from './fake-runs';
import { realLadder } from './ladder';

// code.apply (query-lens design §5.5 as amended; Review Focus 4, the Apply half): its refusals, and its approval
// through F3's real requireApproval with the preview its dry run registered.

afterEach(() => {
  vi.useRealTimers();
});

const DELETE_LINUS = "User::where('email', 'linus@example.test')->delete();";
const DELETE_ONE = {
  connection: 'sqlite',
  operation: 'delete',
  table: 'users',
  statements: 1,
  rows: 1,
} as const;

async function end(
  process: FakeProcess,
  events: Array<CodeRunEvent | Record<string, unknown>>,
): Promise<void> {
  await process.emit({ type: 'status', code: 'started', detail: '8.3.0' });
  for (const event of events) await process.emit(event);
  process.exit(0);
}

/** A run manager on a Project environment of F3's real ladder, and a finished run of `level`. */
async function finishedRun(
  environment: string,
  opts: {
    level?: CodeRunLevel;
    code?: string;
    events?: Array<CodeRunEvent | Record<string, unknown>>;
  } = {},
) {
  const ladder = realLadder();
  const t = setup({ plan: PROJECT_PLAN(ladder.context(environment)), protection: ladder.protection });
  const { runId } = await t.runs.start(
    { code: opts.code ?? DELETE_LINUS, level: opts.level ?? 'dryRun' },
    W1,
    signal,
  );
  await end(
    await t.nextProcess(),
    opts.events ?? [
      { type: 'writes', items: [DELETE_ONE] },
      { type: 'status', code: 'rolledBack' },
      { type: 'status', code: 'complete' },
    ],
  );
  await t.finished(runId);
  ladder.requests.splice(0);
  return { ...t, ladder, runId };
}

describe('code.apply refusals', () => {
  it('NOT_FOUND for an unknown run', async () => {
    const t = setup();
    await expect(t.runs.apply('run_nope', W1, signal)).rejects.toMatchObject({
      code: 'NOT_FOUND',
      hint: 'Dry-run again.',
    });
  });

  it('NOT_FOUND 15 minutes and 1 second after the dry run finished, and accepted just before', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-10-19T10:00:00Z') });
    const late = await finishedRun('local');
    vi.setSystemTime((late.runs.records.get(late.runId)?.finishedAt ?? 0) + CODE_APPLY_WINDOW_MS + 1000);
    await expect(late.runs.apply(late.runId, W1, signal)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    const inTime = await finishedRun('local');
    vi.setSystemTime((inTime.runs.records.get(inTime.runId)?.finishedAt ?? 0) + CODE_APPLY_WINDOW_MS);
    await expect(inTime.runs.apply(inTime.runId, W1, signal)).resolves.toMatchObject({
      runId: expect.any(String) as string,
    });
  });

  it.each([
    ['a Write run', { level: 'write' as const }, 'wasn’t a dry run'],
    [
      'a dry run that threw',
      {
        events: [
          { type: 'writes', items: [DELETE_ONE] },
          {
            type: 'exception',
            class: 'E',
            message: 'x',
            code: '0',
            file: null,
            line: null,
            trace: [],
            previous: [],
          },
          { type: 'status', code: 'complete' },
        ],
      },
      'didn’t finish ok',
    ],
    [
      'a dry run without writes',
      {
        events: [
          { type: 'writes', items: [] },
          { type: 'status', code: 'complete' },
        ],
      },
      'made no writes',
    ],
    [
      'a dry run that lost protection',
      {
        events: [
          { type: 'writes', items: [DELETE_ONE] },
          { type: 'status', code: 'protectionLost', detail: 'sqlite' },
          { type: 'status', code: 'rolledBack' },
          { type: 'status', code: 'complete' },
        ],
      },
      'didn’t roll back cleanly',
    ],
    [
      'a dry run that never rolled back',
      {
        events: [
          { type: 'writes', items: [DELETE_ONE] },
          { type: 'status', code: 'complete' },
        ],
      },
      'didn’t roll back cleanly',
    ],
  ])('INVALID_INPUT for %s', async (_name, opts, message) => {
    const t = await finishedRun('local', opts);
    const attempt = t.runs.apply(t.runId, W1, signal);
    await expect(attempt).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(attempt).rejects.toThrow(message);
  });

  it('INVALID_INPUT for a dry run that is still running', async () => {
    const t = setup();
    const { runId } = await t.runs.start({ code: DELETE_LINUS, level: 'dryRun' }, W1, signal);
    await t.nextProcess();
    await expect(t.runs.apply(runId, W1, signal)).rejects.toThrow('still running');
  });

  it('INVALID_INPUT when the environment’s target changed since the dry run', async () => {
    const ladder = realLadder();
    const plans = [
      PROJECT_PLAN(ladder.context('production')),
      PROJECT_PLAN(ladder.context('production'), {
        target: { kind: 'server', serverId: 'srv_2', path: '/app' },
      }),
    ];
    const t = setup({ plan: plans[0], protection: ladder.protection });
    const { runId } = await t.runs.start({ code: DELETE_LINUS, level: 'dryRun' }, W1, signal);
    await end(await t.nextProcess(), [
      { type: 'writes', items: [DELETE_ONE] },
      { type: 'status', code: 'rolledBack' },
      { type: 'status', code: 'complete' },
    ]);
    await t.finished(runId);
    // setup's plan seam returns opts.plan: swap what it returns.
    Object.assign(plans[0] as object, plans[1]);
    const attempt = t.runs.apply(runId, W1, signal);
    await expect(attempt).rejects.toMatchObject({ code: 'INVALID_INPUT', hint: 'Dry-run again.' });
    await expect(attempt).rejects.toThrow('target changed');
  });
});

describe('code.apply approvals', () => {
  it('passes exactly the hash its dry run registered, and reruns the recorded code as an Apply', async () => {
    const t = await finishedRun('production');
    const requireApproval = vi.spyOn(t.ladder.protection, 'requireApproval');
    const dryRun = t.runs.records.get(t.runId);
    expect(dryRun?.previewHash).toMatch(/^[0-9a-f]{64}$/);
    const { runId } = await t.runs.apply(t.runId, W1, signal);
    expect(requireApproval.mock.calls[0]?.[0]).toMatchObject({
      applet: 'code',
      riskClass: 'write',
      previewHash: dryRun?.previewHash,
      summary: "apply · User::where('email', 'linus@example.test')->delete(); · delete users ×1",
    });
    const [prompt] = t.ladder.requests;
    expect(prompt).toMatchObject({
      rung: 'confirm',
      preview: { summary: expect.stringContaining('dryRun') as string },
    });
    expect(await scriptOptions(await t.nextProcess())).toMatchObject({
      level: 'apply',
      expectWrites: [DELETE_ONE],
    });
    expect(t.runs.records.get(runId)).toMatchObject({
      level: 'apply',
      applyOf: t.runId,
      params: dryRun?.params,
    });
  });

  it('is typed with a danger finding on production, still with the hash', async () => {
    const code = "DB::statement('delete from users where id = 3');";
    const t = await finishedRun('production', { code });
    await t.runs.apply(t.runId, W1, signal);
    expect(t.ladder.requests.map((request) => request.rung)).toEqual(['typed']);
  });

  it('refuses a second Apply, and F3 refuses the preview a second time too', async () => {
    const t = await finishedRun('production');
    await t.runs.apply(t.runId, W1, signal);
    await expect(t.runs.apply(t.runId, W1, signal)).rejects.toThrow('already applied');
    const record = t.runs.records.get(t.runId);
    if (record) record.applied = false;
    await expect(t.runs.apply(t.runId, W1, signal)).rejects.toMatchObject({ code: 'PREVIEW_REQUIRED' });
  });

  it('applies a dry run once: a second call while the first waits for its approval is refused', async () => {
    const pending: Array<() => void> = [];
    let calls = 0;
    const t = setup({
      plan: PROJECT_PLAN({ projectId: 'p1', environmentKey: 'staging' }),
      approve: () =>
        calls++ === 0
          ? Promise.resolve({ approvalId: 'apr_1' })
          : new Promise((resolve) => pending.push(() => resolve({ approvalId: 'apr_2' }))),
    });
    const { runId } = await t.runs.start({ code: DELETE_LINUS, level: 'dryRun' }, W1, signal);
    await end(await t.nextProcess(), [
      { type: 'writes', items: [DELETE_ONE] },
      { type: 'status', code: 'rolledBack' },
      { type: 'status', code: 'complete' },
    ]);
    await t.finished(runId);
    const first = t.runs.apply(runId, W1, signal);
    await expect(t.runs.apply(runId, W1, signal)).rejects.toThrow('already applied');
    await vi.waitFor(() => expect(pending).toHaveLength(1));
    pending[0]?.();
    await expect(first).resolves.toMatchObject({ runId: expect.any(String) as string });
    await expect(t.runs.apply(runId, W1, signal)).rejects.toThrow('already applied');
    expect(t.approve).toHaveBeenCalledTimes(2);
  });

  it('can be applied again after its approval was declined', async () => {
    let calls = 0;
    const t = setup({
      plan: PROJECT_PLAN({ projectId: 'p1', environmentKey: 'staging' }),
      approve: () =>
        calls++ === 1
          ? Promise.reject(suiteError('PROMPT_CANCELLED', 'Declined'))
          : Promise.resolve({ approvalId: 'apr_1' }),
    });
    const { runId } = await t.runs.start({ code: DELETE_LINUS, level: 'dryRun' }, W1, signal);
    await end(await t.nextProcess(), [
      { type: 'writes', items: [DELETE_ONE] },
      { type: 'status', code: 'rolledBack' },
      { type: 'status', code: 'complete' },
    ]);
    await t.finished(runId);
    await expect(t.runs.apply(runId, W1, signal)).rejects.toMatchObject({ code: 'PROMPT_CANCELLED' });
    await expect(t.runs.apply(runId, W1, signal)).resolves.toMatchObject({ runId: expect.any(String) as string });
  });

  it('asks nothing for an Apply outside a Project', async () => {
    const t = setup({ plan: localPlan() });
    const { runId } = await t.runs.start({ code: DELETE_LINUS, level: 'dryRun' }, W1, signal);
    await end(await t.nextProcess(), [
      { type: 'writes', items: [DELETE_ONE] },
      { type: 'status', code: 'rolledBack' },
      { type: 'status', code: 'complete' },
    ]);
    await t.finished(runId);
    await t.runs.apply(runId, W1, signal);
    expect(t.approve).not.toHaveBeenCalled();
  });
});
