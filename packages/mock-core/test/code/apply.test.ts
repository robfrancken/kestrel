import { CODE_APPLY_WINDOW_MS } from '@suite/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { setup, until } from '../helpers';
import {
  answerPrompts,
  eventsOf,
  finishedOf,
  inShop,
  runToEnd,
  SHOP,
  statusCodes,
  watch,
} from './run-helpers';

// code.apply in the mock (query-lens design §5.5; C7 Review Focus 3 and 5): the refusals, the drift case, and Apply
// runs streaming only to the window that asked.

const DELETE = "User::where('email', 'linus@example.test')->delete();";
const SHOP_FOLDER = { kind: 'local', path: '/Users/dev/Code/shop' } as const;

afterEach(() => vi.useRealTimers());

describe('code.apply refuses', () => {
  it('an unknown run NOT_FOUND', async () => {
    const { core, close } = setup();
    await expect(core.code.apply({ runId: 'code-run-404' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    close();
  });

  it('a Write run, a dry run that wrote nothing and one that threw INVALID_INPUT', async () => {
    const { core, close } = setup();
    for (const params of [
      { code: DELETE, level: 'write' as const },
      { code: 'return 2;', level: 'dryRun' as const },
      { code: "throw new RuntimeException('no');", level: 'dryRun' as const },
    ]) {
      const { runId } = await runToEnd(core, { ...params, target: SHOP_FOLDER });
      await expect(core.code.apply({ runId })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    }
    close();
  });

  it('a dry run 15 minutes and 1 second old NOT_FOUND', async () => {
    vi.useFakeTimers();
    const { core, close } = setup();
    const seen = watch(core);
    const { runId } = await core.code.run({ code: DELETE, level: 'dryRun', target: SHOP_FOLDER });
    await vi.advanceTimersByTimeAsync(1000);
    expect(finishedOf(seen)?.outcome).toBe('ok');
    await vi.advanceTimersByTimeAsync(CODE_APPLY_WINDOW_MS + 1000);
    await expect(core.code.apply({ runId })).rejects.toMatchObject({
      code: 'NOT_FOUND',
      hint: 'Dry-run again.',
    });
    close();
  });

  it("a dry run whose environment's target changed since INVALID_INPUT", async () => {
    const { core, close } = setup({ scenario: 'code' });
    answerPrompts(core);
    const { runId } = await runToEnd(core, inShop('staging', DELETE, { level: 'dryRun' }));
    await core.code.environments.save({
      projectId: SHOP,
      environmentKey: 'staging',
      settings: { target: 'docker', service: 'laravel.test', path: '/var/www/html' },
    });
    await expect(core.code.apply({ runId })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    close();
  });
});

describe('code.apply', () => {
  it('applies a dry run within the window, outside a Project without asking', async () => {
    vi.useFakeTimers();
    const { core, close } = setup();
    const asked = answerPrompts(core);
    const seen = watch(core);
    const { runId } = await core.code.run({ code: DELETE, level: 'dryRun', target: SHOP_FOLDER });
    await vi.advanceTimersByTimeAsync(CODE_APPLY_WINDOW_MS - 1000);
    seen.length = 0;
    const apply = await core.code.apply({ runId });
    await vi.advanceTimersByTimeAsync(1000);
    expect(seen.at(-1)).toMatchObject({ name: 'finished', runId: apply.runId, outcome: 'ok' });
    expect(asked).toEqual([]);
    close();
  });

  it('ends applyMismatch, failed, when the code drifts (// drift)', async () => {
    const { core, close } = setup();
    const dryRun = await runToEnd(core, { code: `${DELETE} // drift`, level: 'dryRun', target: SHOP_FOLDER });
    const seen = watch(core);
    await core.code.apply({ runId: dryRun.runId });
    await until(() => finishedOf(seen) !== undefined);
    const events = eventsOf(seen);
    expect(statusCodes(events).slice(-3)).toEqual(['writes', 'status:applyMismatch', 'status:complete']);
    expect(events).toContainEqual({
      type: 'writes',
      items: [{ connection: 'sqlite', operation: 'delete', table: 'users', statements: 1, rows: 2 }],
    });
    expect(finishedOf(seen)?.outcome).toBe('failed');
    close();
  });

  it('streams an Apply only to the window that asked (Review Focus 5)', async () => {
    const { mock, core, close } = setup();
    const other = mock.createClient({ windowId: 'w2' });
    const dryRun = await runToEnd(core, { code: DELETE, level: 'dryRun', target: SHOP_FOLDER });
    const mine = watch(core);
    const theirs = watch(other);
    const { runId } = await other.code.apply({ runId: dryRun.runId });
    await until(() => finishedOf(theirs) !== undefined);
    expect(theirs.every((s) => s.runId === runId)).toBe(true);
    expect(mine).toEqual([]);
    close();
  });
});
