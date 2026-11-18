import type { ConnectionInfo, ObjectRef, ResolvedEnvironment } from '@suite/contracts';
import { flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { people } from '#app/shared/edits/__tests__/fixtures';
import { useConnectionsStore } from '#app/shell/stores/connections';
import { useWorkspaceStore } from '#app/shell/stores/workspace';
import type { FeatureContext } from '#app/shell/types';
import { fixAction, inspectRowItem } from '../send';

// The senders of workflows #3 and #4: the row menu's item and the button beside Review, on only in a Laravel Project
// environment that links the table's connection, and handing over to the database applet's commands.

const TABLE: ObjectRef = {
  connectionId: 'c1',
  database: 'main',
  schema: null,
  name: 'people',
  kind: 'table',
};
const PLACE = { projectId: 'p1', environmentKey: 'local' };

function fakeContext(options: { laravel?: boolean; registered?: string[] } = {}) {
  const registered = options.registered ?? [
    'database.inspectRowAsModel',
    'database.fixThroughApp',
    'code.newScratchpad',
  ];
  const execute = vi.fn<(command: string, args?: unknown) => Promise<unknown>>(() =>
    Promise.resolve(undefined),
  );
  const inline = vi.fn(({ sql }: { sql: string }) =>
    Promise.resolve({ inlined: true, sql: sql.replace('?', '1') }),
  );
  const show = vi.fn();
  const ctx = {
    core: {
      projects: {
        resolve: () =>
          Promise.resolve({
            project: { detected: { laravel: options.laravel ?? true } },
            links: [{ applet: 'database', kind: 'connection', targetId: 'c1' }],
          } as unknown as ResolvedEnvironment),
      },
      code: { queries: { inline } },
      on: () => () => undefined,
    },
    commands: { execute, exists: (id: string) => registered.includes(id) },
    toasts: { show },
    i18n: {
      t: (key: string, params?: Record<string, unknown>) =>
        params ? `${key} ${JSON.stringify(params)}` : key,
    },
  } as unknown as FeatureContext;
  return { ctx, execute, inline, show };
}

beforeEach(() => {
  setActivePinia(createPinia());
  useConnectionsStore().opened({
    connectionId: 'c1',
    currentDatabase: 'main',
    currentSchema: null,
  } as ConnectionInfo);
});

/** The row menu item's reason once the Project check is in. */
async function inspectReason(ctx: FeatureContext, table: ObjectRef, key: Record<string, unknown> | null) {
  useWorkspaceStore().setActiveProject(PLACE);
  inspectRowItem(ctx, table, key as never);
  await flushPromises();
  const item = inspectRowItem(ctx, table, key as never);
  return item?.type === 'item' && item.disabled ? item.label : null;
}

describe('Open this row as a model', () => {
  it('is on in a Laravel Project environment that links the connection, and hands the row over', async () => {
    useWorkspaceStore().setActiveProject(PLACE);
    const { ctx, execute } = fakeContext();
    expect(inspectRowItem(ctx, TABLE, { id: 1 })).toMatchObject({ disabled: true });
    await flushPromises();
    const item = inspectRowItem(ctx, TABLE, { id: 1 });
    expect(item).toMatchObject({
      id: 'row.inspectAsModel',
      label: 'database.throughApp.inspect',
      disabled: false,
    });
    if (item?.type === 'item') item.run();
    expect(execute).toHaveBeenCalledWith('database.inspectRowAsModel', {
      ...PLACE,
      payload: { table: TABLE, key: { id: 1 } },
    });
  });

  it('is off, its label saying why, without a Project, a Laravel app or a key', async () => {
    const { ctx } = fakeContext();
    expect(inspectRowItem(ctx, TABLE, { id: 1 })).toMatchObject({
      disabled: true,
      label: expect.stringContaining('database.throughApp.reason.noProject') as unknown,
    });

    useWorkspaceStore().setActiveProject(PLACE);
    const notLaravel = fakeContext({ laravel: false }).ctx;
    inspectRowItem(notLaravel, TABLE, { id: 1 });
    await flushPromises();
    expect(inspectRowItem(notLaravel, TABLE, { id: 1 })).toMatchObject({
      disabled: true,
      label: expect.stringContaining('database.throughApp.reason.notLaravel') as unknown,
    });
    expect(inspectRowItem(ctx, TABLE, null)).toMatchObject({
      disabled: true,
      label: expect.stringContaining('database.throughApp.reason.noKey') as unknown,
    });
  });

  it('is off for a table outside the connection’s current database or schema, which the app’s models read', async () => {
    const { ctx } = fakeContext();
    expect(await inspectReason(ctx, { ...TABLE, database: 'tenant_b' }, { id: 1 })).toContain(
      'database.throughApp.reason.otherDatabase',
    );
    expect(await inspectReason(ctx, { ...TABLE, schema: 'tenant_b' }, { id: 1 })).toContain(
      'database.throughApp.reason.otherDatabase',
    );
  });

  it('is off for a table no model class name comes from, and a key column Laravel would read as a path', async () => {
    const { ctx } = fakeContext();
    expect(await inspectReason(ctx, { ...TABLE, name: '2fa_codes' }, { id: 1 })).toContain(
      'database.throughApp.reason.noModel',
    );
    expect(await inspectReason(ctx, TABLE, { 'meta->id': 1 })).toContain(
      'database.throughApp.reason.columnName',
    );
  });

  it('says so in a toast when the hand-over fails', async () => {
    useWorkspaceStore().setActiveProject(PLACE);
    const { ctx, execute, show } = fakeContext();
    execute.mockRejectedValueOnce(new Error('too big'));
    inspectRowItem(ctx, TABLE, { id: 1 });
    await flushPromises();
    const item = inspectRowItem(ctx, TABLE, { id: 1 });
    if (item?.type === 'item') item.run();
    await flushPromises();
    expect(show).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'error', title: 'database.throughApp.error.failed' }),
    );
  });

  it('is left out without the code applet', () => {
    const { ctx } = fakeContext({ registered: ['database.inspectRowAsModel'] });
    expect(inspectRowItem(ctx, TABLE, { id: 1 })).toBeNull();
  });
});

describe('Fix this through the app', () => {
  it('hands over the shared change and a WHERE the core filled in; the edits stay staged', async () => {
    useWorkspaceStore().setActiveProject(PLACE);
    const { ctx, execute, inline } = fakeContext();
    const store = people();
    store.edit(0, 'note', 'checked');
    const target = () => ({ ref: TABLE, keyColumns: ['id'] });
    fixAction(ctx, store, target);
    await flushPromises();
    const action = fixAction(ctx, store, target);
    expect(action?.reason).toBeNull();
    await action?.run();
    expect(inline).toHaveBeenCalledWith({ connectionId: 'c1', sql: '"id" = ?', bindings: [1] });
    expect(execute).toHaveBeenCalledWith('database.fixThroughApp', {
      ...PLACE,
      payload: { table: TABLE, where: '"id" = 1', changes: { note: 'checked' } },
    });
    expect(store.pending.value).toBe(1);
  });

  it('is off, saying why, for rows changed differently', () => {
    useWorkspaceStore().setActiveProject(PLACE);
    const { ctx } = fakeContext();
    const store = people();
    store.edit(0, 'note', 'a');
    store.edit(1, 'note', 'b');
    expect(fixAction(ctx, store, () => ({ ref: TABLE, keyColumns: ['id'] }))?.reason).toBe(
      'database.throughApp.reason.differentChanges',
    );
  });

  it('is off for a table in another database, or with no model class name', async () => {
    useWorkspaceStore().setActiveProject(PLACE);
    const { ctx } = fakeContext();
    const store = people();
    store.edit(0, 'note', 'checked');
    for (const [table, reason] of [
      [{ ...TABLE, database: 'tenant_b' }, 'otherDatabase'],
      [{ ...TABLE, name: '2fa_codes' }, 'noModel'],
    ] as const) {
      const target = () => ({ ref: table, keyColumns: ['id'] });
      fixAction(ctx, store, target);
      await flushPromises();
      expect(fixAction(ctx, store, target)?.reason).toBe(`database.throughApp.reason.${reason}`);
    }
  });

  it('says so in a toast when the hand-over fails', async () => {
    useWorkspaceStore().setActiveProject(PLACE);
    const { ctx, execute, show } = fakeContext();
    execute.mockRejectedValueOnce(new Error('too big'));
    const store = people();
    store.edit(0, 'note', 'checked');
    const target = () => ({ ref: TABLE, keyColumns: ['id'] });
    fixAction(ctx, store, target);
    await flushPromises();
    await fixAction(ctx, store, target)?.run();
    expect(show).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'error', title: 'database.throughApp.error.failed' }),
    );
  });
});
