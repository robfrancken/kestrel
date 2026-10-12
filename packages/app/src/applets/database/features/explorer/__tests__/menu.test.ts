import type { ObjectRef } from '@suite/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { defineFeature, type MenuContext } from '../../../../../shell/types';
import { objectNames } from '../composables/clipboard';
import { objectMenu } from '../composables/menu';
import {
  byTestId,
  click,
  CONNECTION_IDS,
  eventually,
  mountExplorer,
  openInExplorer,
  settle,
  testIds,
  waitFor,
  type TestApp,
  useLayoutStub,
} from './helpers';

// WP 2.1 items 5 and 7: object context menus (acceptance criterion 3), refresh and reveal.

useLayoutStub();
let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const ordersRef: ObjectRef = {
  connectionId: CONNECTION_IDS.prodEu,
  database: 'shop',
  schema: 'public',
  name: 'orders',
  kind: 'table',
};

const ran: { id: string; args: unknown }[] = [];
const record = (id: string) => ({
  id,
  title: 'fixture.hello',
  palette: false,
  run: (args: unknown) => void ran.push({ id, args }),
});
const contributor = defineFeature({
  id: 'contributor',
  commands: [record('test.open'), record('test.openFirst'), record('test.export'), record('test.never')],
  menus: [
    {
      menu: 'objectContext',
      command: 'test.open',
      group: '0-open',
      order: 2,
      args: (ctx) => ({ ref: ctx.target?.ref }),
    },
    { menu: 'objectContext', command: 'test.openFirst', group: '0-open', order: 1 },
    { menu: 'objectContext', command: 'test.export', group: '5-transfer', order: 1 },
    { menu: 'objectContext', command: 'nope.missing', group: '0-open', order: 3 },
    { menu: 'objectContext', command: 'test.never', group: '0-open', when: () => false },
    { menu: 'app.file', command: 'test.export' },
  ],
});

const openMenuOn = async (id: string): Promise<void> => {
  const row = await waitFor(id);
  row.dispatchEvent(
    new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }),
  );
  await waitFor('explorer.menu');
  await settle();
};
const menuItems = (): string[] =>
  testIds('explorer.menu.').filter(
    (id) => id.startsWith('explorer.menu.item.') || id === 'explorer.menu.separator',
  );

describe('objectMenu', () => {
  it('keeps objectContext items whose command exists and is enabled, sorted by group then order', () => {
    const context = { target: { ref: ordersRef } } as unknown as MenuContext;
    const entries = objectMenu(contributor.menus ?? [], {
      exists: (id) => id.startsWith('test.'),
      inScope: () => true,
      context,
      title: (id) => id,
    });
    expect(entries.map((e) => (e === 'separator' ? '-' : e.command))).toEqual([
      'test.openFirst',
      'test.open',
      '-',
      'test.export',
    ]);
    const open = entries.find((e) => e !== 'separator' && e.command === 'test.open');
    expect(open !== 'separator' && open?.args).toEqual({ ref: ordersRef });
  });
});

describe('object names', () => {
  it('quotes with the dialect and qualifies with the schema or the database', () => {
    expect(objectNames(ordersRef, 'postgres', 'schema')).toEqual({
      name: 'orders',
      qualified: 'public.orders',
      quoted: '"public"."orders"',
    });
    expect(objectNames({ ...ordersRef, schema: null }, 'mysql', 'database')).toEqual({
      name: 'orders',
      qualified: 'shop.orders',
      quoted: '`shop`.`orders`',
    });
    expect(objectNames({ ...ordersRef, schema: null, database: 'main' }, 'sqlite', null)).toEqual({
      name: 'orders',
      qualified: 'orders',
      quoted: '"orders"',
    });
  });
});

describe('the object context menu', () => {
  it('shows contributed items in their groups beside the explorer’s own, and hides missing commands', async () => {
    ran.length = 0;
    app = await mountExplorer({ features: [{ feature: contributor, applet: 'database' }] });
    await openInExplorer(app, CONNECTION_IDS.prodEu);
    await openMenuOn('explorer.node.table.public.orders');
    expect(menuItems()).toEqual([
      'explorer.menu.item.test.openFirst',
      'explorer.menu.item.test.open',
      'explorer.menu.separator',
      'explorer.menu.item.explorer.showDdl',
      'explorer.menu.separator',
      'explorer.menu.item.test.export',
      'explorer.menu.separator',
      'explorer.menu.item.explorer.copyName',
      'explorer.menu.item.explorer.copyQualifiedName',
      'explorer.menu.item.explorer.copyQuotedName',
      'explorer.menu.separator',
      'explorer.menu.item.explorer.refresh',
      'explorer.menu.item.explorer.reveal',
    ]);
    await click('explorer.menu.item.test.open');
    expect(ran).toEqual([{ id: 'test.open', args: { ref: ordersRef } }]);
    expect(byTestId('explorer.menu')).toBeNull();
  });

  it('copies the name, the qualified name and the quoted name', async () => {
    app = await mountExplorer();
    const writes: string[] = [];
    vi.spyOn(app.shell.platform.clipboard, 'writeText').mockImplementation((text) => {
      writes.push(text);
      return Promise.resolve();
    });
    await openInExplorer(app, CONNECTION_IDS.prodEu);
    for (const id of ['copyName', 'copyQualifiedName', 'copyQuotedName']) {
      await openMenuOn('explorer.node.table.public.orders');
      await click(`explorer.menu.item.explorer.${id}`);
    }
    expect(writes).toEqual(['orders', 'public.orders', '"public"."orders"']);
  });

  it('opens from the keyboard with Shift+F10 on the selected row', async () => {
    app = await mountExplorer();
    await openInExplorer(app, CONNECTION_IDS.prodEu);
    await click('explorer.node.table.public.orders');
    const tree = byTestId('explorer.tree') as HTMLElement;
    tree.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true, cancelable: true }),
    );
    await waitFor('explorer.menu.item.explorer.copyName');
  });

  it('offers no Show DDL on a schema', async () => {
    app = await mountExplorer();
    await openInExplorer(app, CONNECTION_IDS.prodEu);
    await openMenuOn('explorer.node.schema.public');
    expect(menuItems()).not.toContain('explorer.menu.item.explorer.showDdl');
    expect(menuItems()).toContain('explorer.menu.item.explorer.refresh');
  });
});

describe('explorer.refresh and explorer.reveal', () => {
  it('refresh calls schema.refresh for the active connection', async () => {
    app = await mountExplorer();
    const events: unknown[] = [];
    app.shell.core.client.on('schema.invalidated', (e) => void events.push(e));
    await openInExplorer(app, CONNECTION_IDS.prodEu);
    await app.shell.featureContext.commands.execute('explorer.refresh');
    await eventually(() =>
      expect(events).toEqual([
        { connectionId: CONNECTION_IDS.prodEu, database: null, schema: null, ref: null },
      ]),
    );
  });

  it('reveal expands the path to an object and selects it', async () => {
    app = await mountExplorer();
    await openInExplorer(app, CONNECTION_IDS.prodEu);
    expect(byTestId('explorer.node.table.analytics.page_views')).toBeNull();
    await app.shell.featureContext.commands.execute('explorer.reveal', {
      ref: { ...ordersRef, schema: 'analytics', name: 'page_views' },
    });
    const node = await waitFor('explorer.node.table.analytics.page_views');
    await eventually(() => expect(node.getAttribute('aria-selected')).toBe('true'));
    expect(byTestId('explorer.tree')?.getAttribute('aria-activedescendant')).toBe(node.id);
  });
});
