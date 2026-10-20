import type { CoreEvents } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { setup } from '../helpers';
import { answerPrompts, eventsOf, inShop, runToEnd, statusCodes, watch } from './run-helpers';

// Query-lens design §5.1–§5.5 and §5.13 as amended (C7 Review Focus 2): the levels on the suite ladder in the mock.

const DELETE = "User::where('email', 'linus@example.test')->delete();";
const BLOG = { kind: 'local', path: '/Users/dev/Code/blog' } as const;
const SHOP_FOLDER = { kind: 'local', path: '/Users/dev/Code/shop' } as const;

type Confirm = Extract<CoreEvents['prompt.request'], { kind: 'confirm' }>;
const confirms = (asked: CoreEvents['prompt.request'][]): Confirm[] =>
  asked.flatMap((p) => (p.kind === 'confirm' ? [p] : []));

describe('on shop / production', () => {
  it('asks a plain confirmation for a Read-only run, which rolls back', async () => {
    const { core, close } = setup({ scenario: 'code' });
    const asked = answerPrompts(core);
    const { events, finished } = await runToEnd(
      core,
      inShop('production', 'User::first();', { level: 'readOnly' }),
    );
    expect(confirms(asked)).toEqual([
      expect.objectContaining({
        riskClass: 'execute',
        rung: 'confirm',
        action: 'readOnly · User::first();',
        target: 'shop · Production (server shop-prod:/var/www/shop/current)',
      }),
    ]);
    expect(confirms(asked)[0]?.typed).toBeUndefined();
    expect(statusCodes(events).slice(-2)).toEqual(['status:rolledBack', 'status:complete']);
    expect(statusCodes(events)).not.toContain('writes');
    expect(finished.outcome).toBe('ok');
    close();
  });

  it('rejects a direct Write PREVIEW_REQUIRED, asking nothing and sending no event', async () => {
    const { core, close } = setup({ scenario: 'code' });
    const asked = answerPrompts(core);
    const seen = watch(core);
    await expect(core.code.run(inShop('production', DELETE))).rejects.toMatchObject({
      code: 'PREVIEW_REQUIRED',
      data: { riskClass: 'write', reason: 'missing' },
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(asked).toEqual([]);
    expect(seen).toEqual([]);
    close();
  });

  it('lists a Dry run’s delete, rolls it back, and applies it after a confirmation', async () => {
    const { core, close } = setup({ scenario: 'code' });
    const asked = answerPrompts(core);
    const dryRun = await runToEnd(core, inShop('production', DELETE, { level: 'dryRun' }));
    const writes = [{ connection: 'pgsql', operation: 'delete', table: 'users', statements: 1, rows: 1 }];
    expect(statusCodes(dryRun.events).slice(-3)).toEqual(['writes', 'status:rolledBack', 'status:complete']);
    expect(dryRun.events).toContainEqual({ type: 'writes', items: writes });
    expect(dryRun.events.find((e) => e.type === 'query')).toMatchObject({
      sql: 'delete from "users" where "id" = ?',
      rows: 1,
    });

    const seen = watch(core);
    const { runId } = await core.code.apply({ runId: dryRun.runId });
    expect(runId).not.toBe(dryRun.runId);
    await new Promise<void>((resolve) => core.on('code.run.finished', () => resolve()));
    // The dry run's preview: Apply asks the write rung with its hash, which the ladder matched.
    expect(confirms(asked).at(-1)).toMatchObject({
      riskClass: 'write',
      rung: 'confirm',
      action: "apply · User::where('email', 'linus@example.test')->delete(); · delete users ×1",
    });
    expect(confirms(asked).at(-1)?.preview?.summary).toContain('delete users ×1');
    const events = eventsOf(seen);
    expect(statusCodes(events).slice(-3)).toEqual(['writes', 'status:applied', 'status:complete']);
    expect(events).toContainEqual({ type: 'status', code: 'applied', detail: 'pgsql' });
    expect(seen.at(-1)).toMatchObject({ name: 'finished', runId, outcome: 'ok' });
    close();
  });

  it('makes the approval typed for a danger finding, even in Read-only', async () => {
    const { core, close } = setup({ scenario: 'code' });
    const asked = answerPrompts(core);
    await runToEnd(core, inShop('production', 'User::truncate();', { level: 'readOnly' }));
    expect(confirms(asked)).toEqual([
      expect.objectContaining({
        riskClass: 'destructive',
        rung: 'typed',
        typed: { expected: 'production' },
        action: 'readOnly · User::truncate(); · lint truncate:1',
      }),
    ]);
    close();
  });

  it('rejects PROMPT_CANCELLED with no code.run event when the approval is declined', async () => {
    const { core, close } = setup({ scenario: 'code' });
    answerPrompts(core, false);
    const seen = watch(core);
    for (const level of ['readOnly', 'dryRun'] as const)
      await expect(core.code.run(inShop('production', DELETE, { level }))).rejects.toMatchObject({
        code: 'PROMPT_CANCELLED',
      });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(seen).toEqual([]);
    close();
  });
});

describe('the levels', () => {
  it('refuses a write in Read-only, just before the exception', async () => {
    const { core, close } = setup({ scenario: 'code' });
    answerPrompts(core);
    const { events, finished } = await runToEnd(core, inShop('production', DELETE, { level: 'readOnly' }));
    expect(statusCodes(events)).toEqual([
      'status:started',
      'status:readOnlyBlocked',
      'exception',
      'status:rolledBack',
      'status:complete',
    ]);
    expect(events[1]).toEqual({ type: 'status', code: 'readOnlyBlocked', detail: 'pgsql' });
    expect(events[2]).toMatchObject({
      class: 'Illuminate\\Database\\QueryException',
      code: '25006',
      query: { sql: 'delete from "users" where "id" = ?', bindings: [1], connection: 'pgsql' },
    });
    expect(events[2]?.type === 'exception' && events[2].message).toContain('SQLSTATE[25006]');
    expect(finished.outcome).toBe('exception');
    close();
  });

  it('fails Read-only closed on a plain-PHP folder, before the code runs', async () => {
    const { core, close } = setup();
    const { events, finished } = await runToEnd(core, {
      code: 'echo "hi";',
      level: 'readOnly',
      target: BLOG,
    });
    expect(statusCodes(events)).toEqual(['status:started', 'status:readOnlyUnavailable']);
    expect(finished.outcome).toBe('failed');
    close();
  });

  it('commits a Write run’s writes and reports them', async () => {
    const { core, close } = setup();
    const { events } = await runToEnd(core, {
      code: "User::create(['name' => 'Ada']);",
      level: 'write',
      target: SHOP_FOLDER,
    });
    expect(events.slice(-2)).toEqual([
      {
        type: 'writes',
        items: [{ connection: 'sqlite', operation: 'insert', table: 'users', statements: 1, rows: 1 }],
      },
      { type: 'status', code: 'complete' },
    ]);
    close();
  });

  it('refuses DB::commit in a guarded level, and TRUNCATE on MySQL', async () => {
    const { core, close } = setup({ scenario: 'code' });
    answerPrompts(core);
    const commit = await runToEnd(core, { code: 'DB::commit();', level: 'dryRun', target: SHOP_FOLDER });
    expect(commit.events.slice(1, 3)).toEqual([
      { type: 'status', code: 'statementBlocked', detail: 'COMMIT' },
      expect.objectContaining({ type: 'exception', class: 'SuiteCode\\ProtectionException' }),
    ]);
    const truncate = await runToEnd(core, inShop('staging', 'Order::truncate();', { level: 'dryRun' }));
    expect(truncate.events[1]).toEqual({
      type: 'status',
      code: 'statementBlocked',
      detail: 'TRUNCATE TABLE',
    });
    const write = await runToEnd(core, { code: 'DB::commit();', level: 'write', target: SHOP_FOLDER });
    expect(statusCodes(write.events)).not.toContain('status:statementBlocked');
    close();
  });

  it('fails a Dry run of plain PHP closed before the code runs, in a folder and globally', async () => {
    const { core, close } = setup();
    for (const where of [{ target: BLOG }, {}]) {
      const { events, finished } = await runToEnd(core, { code: 'return 1;', level: 'dryRun', ...where });
      expect(statusCodes(events)).toEqual(['status:started', 'status:rollbackUnavailable']);
      expect(finished.outcome).toBe('failed');
    }
    close();
  });

  it('lets the old rollback flag run plain PHP with nothing to roll back, only outside a Project', async () => {
    const { core, close } = setup();
    for (const where of [{ target: BLOG }, {}]) {
      const { events, finished } = await runToEnd(core, { code: 'return 1;', rollback: true, ...where });
      expect(statusCodes(events)).toEqual([
        'status:started',
        'status:rollbackUnavailable',
        'result',
        'status:complete',
      ]);
      expect(finished.outcome).toBe('ok');
    }
    const project = await core.projects.create({ rootPath: BLOG.path });
    const inBlog = await runToEnd(core, {
      code: 'return 1;',
      rollback: true,
      projectId: project.id,
      environmentKey: 'local',
    });
    expect(statusCodes(inBlog.events)).toEqual(['status:started', 'status:rollbackUnavailable']);
    expect(inBlog.finished.outcome).toBe('failed');
    close();
  });
});

describe('approvals', () => {
  it('asks nothing outside a Project, and lets findings escalate only in protected environments', async () => {
    const { core, close } = setup({ scenario: 'code' });
    const asked = answerPrompts(core);
    await runToEnd(core, { code: 'User::truncate();', level: 'write', target: SHOP_FOLDER });
    await runToEnd(core, inShop('local', 'User::truncate();'));
    expect(asked).toEqual([]);
    await runToEnd(core, inShop('staging', 'User::truncate();', { level: 'dryRun' }));
    expect(confirms(asked)).toEqual([
      expect.objectContaining({ riskClass: 'destructive', rung: 'typed', typed: { expected: 'staging' } }),
    ]);
    close();
  });
});
