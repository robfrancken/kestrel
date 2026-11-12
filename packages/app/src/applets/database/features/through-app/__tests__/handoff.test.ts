import {
  HandoffEnvelopeSchema,
  handoffSpec,
  type ConnectionInfo,
  type ObjectRef,
  type ResolvedEnvironment,
} from '@suite/contracts';
import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useConnectionsStore } from '#app/shell/stores/connections';
import type { FeatureContext } from '#app/shell/types';
import { fixThroughApp, inspectRowAsModel } from '../composables/handoff';
import en from '../locales/en.json';

// Workflows #3 and #4 (suite principles §5.3): the database applet's side builds the scratchpad and hands it to
// code.newScratchpad, Read-only for a row, Dry run for a change, in the envelope's Project environment.

const TABLE: ObjectRef = {
  connectionId: 'c1',
  database: 'shop',
  schema: null,
  name: 'order_items',
  kind: 'table',
};
const PLACE = { projectId: 'p1', environmentKey: 'production' };

function fakeContext(options: { laravel?: boolean; linked?: readonly string[] } = {}) {
  const execute = vi.fn<(command: string, args?: unknown) => Promise<unknown>>(() =>
    Promise.resolve(undefined),
  );
  const show = vi.fn();
  const resolve = vi.fn(() =>
    Promise.resolve({
      project: { detected: { laravel: options.laravel ?? true } },
      links: (options.linked ?? ['c1']).map((targetId) => ({
        applet: 'database',
        kind: 'connection',
        targetId,
      })),
    } as unknown as ResolvedEnvironment),
  );
  const ctx = {
    core: { projects: { resolve } },
    commands: { execute, exists: () => true },
    toasts: { show },
    i18n: { t: (key: string) => key },
  } as unknown as FeatureContext;
  return { ctx, execute, show };
}

beforeEach(() => {
  setActivePinia(createPinia());
  useConnectionsStore().opened({
    connectionId: 'c1',
    currentDatabase: 'shop',
    currentSchema: null,
  } as ConnectionInfo);
});

/** The one code.newScratchpad call, checked against the catalogue's envelope as the shell checks it. */
function handedOver(execute: ReturnType<typeof fakeContext>['execute']) {
  expect(execute).toHaveBeenCalledTimes(1);
  const [command, args] = execute.mock.calls[0] ?? [];
  expect(command).toBe('code.newScratchpad');
  const spec = handoffSpec('code.newScratchpad');
  expect(spec).not.toBeNull();
  return HandoffEnvelopeSchema(spec?.payload ?? (null as never)).parse(args);
}

describe('database.inspectRowAsModel', () => {
  it('opens a Read-only scratchpad that loads the row through its model, in the same environment', async () => {
    const { ctx, execute } = fakeContext();
    await inspectRowAsModel(ctx, { ...PLACE, payload: { table: TABLE, key: { id: 42 } } });
    const args = handedOver(execute);
    expect(args).toMatchObject({ ...PLACE, payload: { level: 'readOnly' } });
    const code = (args.payload as { code: string }).code;
    expect(code).toContain('\\App\\Models\\OrderItem::query()');
    expect(code).toContain("->where('id', 42)");
  });

  it('opens nothing, and says why, outside a Laravel Project environment that links the connection', async () => {
    for (const [options, envelope, reason] of [
      [{ laravel: false }, PLACE, 'notLaravel'],
      [{ linked: ['c2'] }, PLACE, 'notLinked'],
      [{}, {}, 'noProject'],
    ] as const) {
      const { ctx, execute, show } = fakeContext(options);
      await inspectRowAsModel(ctx, { ...envelope, payload: { table: TABLE, key: { id: 42 } } });
      expect(execute).not.toHaveBeenCalled();
      expect(show).toHaveBeenCalledWith(
        expect.objectContaining({ kind: 'error', description: `database.throughApp.reason.${reason}` }),
      );
    }
  });

  it('opens nothing, and says why, for a table outside the connection’s current database, or with no model', async () => {
    for (const [table, key, reason] of [
      [{ ...TABLE, database: 'tenant_b' }, { id: 42 }, 'otherDatabase'],
      [{ ...TABLE, schema: 'tenant_b' }, { id: 42 }, 'otherDatabase'],
      [{ ...TABLE, name: '2fa_codes' }, { id: 42 }, 'noModel'],
      [TABLE, { 'meta->id': 42 }, 'columnName'],
    ] as const) {
      const { ctx, execute, show } = fakeContext();
      await inspectRowAsModel(ctx, { ...PLACE, payload: { table, key } });
      expect(execute).not.toHaveBeenCalled();
      expect(show).toHaveBeenCalledWith(
        expect.objectContaining({ kind: 'error', description: `database.throughApp.reason.${reason}` }),
      );
    }
  });

  it('says so in a toast when the scratchpad can’t open', async () => {
    const { ctx, execute, show } = fakeContext();
    execute.mockRejectedValueOnce(new Error('too big'));
    await inspectRowAsModel(ctx, { ...PLACE, payload: { table: TABLE, key: { id: 42 } } });
    expect(show).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'error', title: 'database.throughApp.error.failed' }),
    );
  });

  it('opens nothing for a key PHP can’t carry', async () => {
    const { ctx, execute, show } = fakeContext();
    await inspectRowAsModel(ctx, {
      ...PLACE,
      payload: { table: TABLE, key: { id: { $t: 'bytes', base64: 'AA==' } } },
    });
    expect(execute).not.toHaveBeenCalled();
    expect(show).toHaveBeenCalledWith(expect.objectContaining({ title: 'throughApp.error.code' }));
  });
});

describe('database.fixThroughApp', () => {
  it('opens a Dry run scratchpad that applies the change through the model', async () => {
    const { ctx, execute } = fakeContext();
    await fixThroughApp(ctx, {
      ...PLACE,
      payload: { table: TABLE, where: '`id` IN (1, 2)', changes: { note: "it's ?> ${x}" } },
    });
    const args = handedOver(execute);
    expect(args).toMatchObject({ ...PLACE, payload: { level: 'dryRun' } });
    const code = (args.payload as { code: string }).code;
    expect(code).toContain("->whereRaw('`id` IN (1, 2)')");
    expect(code).toContain("'note' => 'it\\'s ?> ${x}',");
    expect(code).toContain('->save();');
  });

  it('opens nothing, and says why, for a table in another database or a column Laravel reads as a path', async () => {
    for (const [table, changes, reason] of [
      [{ ...TABLE, database: 'tenant_b' }, { note: 'x' }, 'otherDatabase'],
      [TABLE, { 'meta->role': 'admin' }, 'columnName'],
    ] as const) {
      const { ctx, execute, show } = fakeContext();
      await fixThroughApp(ctx, { ...PLACE, payload: { table, where: '`id` = 1', changes } });
      expect(execute).not.toHaveBeenCalled();
      expect(show).toHaveBeenCalledWith(
        expect.objectContaining({ kind: 'error', description: `database.throughApp.reason.${reason}` }),
      );
    }
  });

  it('says that a dry run doesn’t stop what observers do outside the database', () => {
    expect(en.throughApp.comment.dryRun).toMatch(
      /observers can still send mail, queue jobs and make HTTP calls/,
    );
  });
});
