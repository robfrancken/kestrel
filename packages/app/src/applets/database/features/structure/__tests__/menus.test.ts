import type { ObjectKind, ObjectRef } from '@suite/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { defineFeature, type MenuContext } from '../../../../../shell/types';
import { CONNECTION_IDS, mountStructure, type TestApp } from './helpers';

// WP 2.4 item 7: the objectContext items (Open structure, Edit definition, Drop, Truncate, Rename, and "Create
// table…" on schema and database nodes) and the tableToolbar "Structure" item. An item is shown the way the
// explorer's menu shows them: its command exists, is in scope, and its `when` says yes.

vi.setConfig({ testTimeout: 60_000 });

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const queryFeature = defineFeature({
  id: 'query-stub',
  commands: [{ id: 'query.newTab', title: 'query-stub.newTab', run: () => undefined }],
});

function target(kind: ObjectKind, name = 'orders'): ObjectRef {
  return { connectionId: CONNECTION_IDS.prodEu, database: 'shop', schema: 'public', name, kind };
}

/** The visible items of a menu for a target, with their args. */
function items(opened: TestApp, menu: 'objectContext' | 'tableToolbar', ref: ObjectRef) {
  const context: MenuContext = {
    ...opened.shell.context.view,
    target: { ref, connectionId: ref.connectionId },
  };
  return opened.shell.registry.menus
    .filter(
      (m) =>
        m.menu === menu &&
        m.command.startsWith('structure.') &&
        opened.shell.commands.exists(m.command) &&
        opened.shell.commands.inScope(m.command) &&
        (m.when?.(context) ?? true),
    )
    .map((m) => ({ command: m.command, title: m.title, args: m.args?.(context) }));
}

const commands = (list: { command: string }[]): string[] => list.map((i) => i.command).sort();

describe('menus', () => {
  it('offers table actions on tables, without Edit definition', async () => {
    app = await mountStructure(CONNECTION_IDS.prodEu, [queryFeature]);
    const table = items(app, 'objectContext', target('table'));
    expect(commands(table)).toEqual([
      'structure.drop',
      'structure.open',
      'structure.rename',
      'structure.truncate',
    ]);
    expect(table.find((i) => i.command === 'structure.open')?.args).toEqual({ ref: target('table') });
  });

  it('offers Edit definition on views and routines once a query tab can be opened', async () => {
    app = await mountStructure(CONNECTION_IDS.prodEu);
    expect(commands(items(app, 'objectContext', target('view')))).toEqual([
      'structure.drop',
      'structure.open',
      'structure.rename',
    ]);
    expect(commands(items(app, 'objectContext', target('function')))).toEqual(['structure.drop']);
    app.unmount();

    app = await mountStructure(CONNECTION_IDS.prodEu, [queryFeature]);
    expect(commands(items(app, 'objectContext', target('view')))).toContain('structure.editDefinition');
    expect(commands(items(app, 'objectContext', target('function')))).toEqual([
      'structure.drop',
      'structure.editDefinition',
    ]);
    expect(commands(items(app, 'objectContext', target('trigger')))).toContain('structure.editDefinition');
  });

  it('offers Create table on schema and database nodes', async () => {
    app = await mountStructure(CONNECTION_IDS.prodEu);
    const schema = items(app, 'objectContext', { ...target('schema', 'public'), schema: null });
    expect(commands(schema)).toEqual(['structure.createTable', 'structure.drop']);
    expect(schema.find((i) => i.command === 'structure.createTable')?.args).toEqual({
      database: 'shop',
      schema: 'public',
    });
    const database = items(app, 'objectContext', {
      ...target('database', 'shop'),
      database: null,
      schema: null,
    });
    expect(commands(database)).toEqual([
      'structure.createDatabase',
      'structure.createSchema',
      'structure.createTable',
      'structure.drop',
    ]);
    expect(database.find((i) => i.command === 'structure.createTable')?.args).toEqual({
      database: 'shop',
      schema: null,
    });
  });

  it('puts Create database… and Create schema… in the Connection menu (STRUCT-3)', async () => {
    app = await mountStructure(CONNECTION_IDS.prodEu);
    const inMenu = app.shell.registry.menus.filter((m) => m.menu === 'app.connection').map((m) => m.command);
    expect(inMenu).toEqual(expect.arrayContaining(['structure.createDatabase', 'structure.createSchema']));
  });

  it('adds "Structure" to the table toolbar', async () => {
    app = await mountStructure(CONNECTION_IDS.prodEu);
    const toolbar = items(app, 'tableToolbar', target('table'));
    expect(toolbar).toEqual([
      { command: 'structure.open', title: 'structure.command.toolbar', args: { ref: target('table') } },
    ]);
    expect(app.shell.featureContext.i18n.t('structure.command.toolbar')).toBe('Structure');
  });
});
