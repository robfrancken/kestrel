import type { ObjectRef, ResolvedEnvironment } from '@suite/contracts';
import { flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { people } from '#app/shared/edits/__tests__/fixtures';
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
    toasts: { show: vi.fn() },
    i18n: {
      t: (key: string, params?: Record<string, unknown>) =>
        params ? `${key} ${JSON.stringify(params)}` : key,
    },
  } as unknown as FeatureContext;
  return { ctx, execute, inline };
}

beforeEach(() => {
  setActivePinia(createPinia());
});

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
});
