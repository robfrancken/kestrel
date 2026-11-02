import { suiteError, type DiffItem } from '@suite/contracts';
import { describe, expect, it, vi } from 'vitest';

import type { FeatureContext } from '#app/shell/types';
import { createSession } from '../composables/session';
import { DEFAULT_OPTIONS, type SchemaDiffPayload } from '../types';

// The session's handling of what an apply answers (WP 5.12 Task 7.3), against a core that answers what each case needs.

const item = (id: string): DiffItem => ({
  id,
  kind: 'table',
  change: 'added',
  name: id,
  parentId: null,
  sourceDdl: null,
  targetDdl: null,
  destructive: false,
});

const scope = { connectionId: 'c1', database: null, schema: null };
const PAYLOAD: SchemaDiffPayload = { source: scope, target: scope, options: DEFAULT_OPTIONS };

function sessionWith(apply: () => Promise<unknown>) {
  const statements = Array.from({ length: 7 }, (_, i) => `CREATE TABLE t${i} (id int)`);
  const core = {
    diff: {
      compare: vi.fn(() =>
        Promise.resolve({ diffId: 'd1', engine: 'mysql', items: [item('i1'), item('i2')], comparedAt: '' }),
      ),
      script: vi.fn(({ format }: { format: string }) =>
        Promise.resolve({
          text: format,
          statements,
          warnings: [],
          destructiveItemIds: [],
          transactional: false,
        }),
      ),
      apply: vi.fn(apply),
    },
  };
  const ctx = {
    core,
    tabs: { update: vi.fn() },
    toasts: { show: vi.fn() },
    i18n: { t: (key: string) => key },
    services: { get: () => ({ confirm: vi.fn(() => Promise.resolve(true)) }) },
  } as unknown as FeatureContext;
  return Object.assign(
    createSession(ctx, 't1', () => PAYLOAD),
    { core },
  );
}

describe('an apply that fails', () => {
  it('keeps how many statements stayed applied, for "3 of 7 statements ran"', async () => {
    const session = sessionWith(() =>
      Promise.reject(suiteError('QUERY_ERROR', 'boom', { data: { executedStatements: 3 } })),
    );
    await session.compare();
    await session.review();
    await session.apply();
    expect(session.state.applyError?.executed).toBe(3);
    expect(session.state.script?.statements).toHaveLength(7);
    expect(session.state.reviewing).toBe(false);
  });

  it('shows the banner for a changed target or an expired comparison, not an error', async () => {
    for (const reason of ['targetChanged', 'diffExpired'] as const) {
      const session = sessionWith(() =>
        Promise.reject(suiteError('INVALID_INPUT', 'no', { data: { reason } })),
      );
      await session.compare();
      await session.review();
      await session.apply();
      expect(session.state.banner).toBe(reason);
      expect(session.state.applyError).toBeNull();
    }
  });
});

describe('the review', () => {
  it('shows the SQL that runs, even while the script pane shows a Laravel migration', async () => {
    const session = sessionWith(() => Promise.resolve({ status: 'ok', executed: 7 }));
    await session.compare();
    session.setFormat('laravel');
    await vi.waitFor(() => expect(session.state.script?.text).toBe('laravel'));
    await session.review();
    expect(session.state.reviewing).toBe(true);
    expect(session.state.reviewScript?.text).toBe('sql');
    expect(session.state.script?.text).toBe('laravel');
  });

  it("shows and applies the selection as it is when Apply is pressed, not the script pane's older one", async () => {
    const session = sessionWith(() => Promise.resolve({ status: 'ok', executed: 1 }));
    await session.compare();
    // Pressed before the debounce writes the pane's script again: the review writes its own for i1.
    session.setChecked(new Set(['i1']));
    await session.review();
    expect(session.state.reviewing).toBe(true);
    expect(session.core.diff.script).toHaveBeenLastCalledWith({
      diffId: 'd1',
      selection: ['i1'],
      format: 'sql',
    });
    session.setChecked(new Set(['i2']));
    await session.apply();
    expect(session.core.diff.apply).toHaveBeenCalledWith({ diffId: 'd1', selection: ['i1'] });
  });
});
