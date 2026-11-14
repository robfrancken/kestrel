import type { ObjectKind, ObjectRef } from '@suite/contracts';
import { EditorView } from '@codemirror/view';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';

import { defineFeature } from '#app/shell/types';
import {
  byTestId,
  click,
  CONNECTION_IDS,
  eventually,
  mountExplorer,
  openInExplorer,
  settle,
  waitFor,
  type TestApp,
  useLayoutStub,
} from './helpers';
import { inert, reasonOf } from '#app/shell/__tests__/tooltip';

// WP 2.1 item 6 and acceptance criterion 4: the read-only DDL viewer tab.

useLayoutStub();
let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const ref = (name: string, kind: ObjectKind, signature?: string): ObjectRef => ({
  connectionId: CONNECTION_IDS.prodEu,
  database: 'shop',
  schema: 'public',
  name,
  kind,
  ...(signature === undefined ? {} : { signature }),
});

/** The text in the DDL tab's editor. */
async function editorText(): Promise<string> {
  const host = await waitFor('explorer.ddl.editor');
  let view: EditorView | null = null;
  await eventually(() => {
    const dom = host.querySelector('.cm-editor');
    view = dom instanceof HTMLElement ? EditorView.findFromDOM(dom) : null;
    expect(view).not.toBeNull();
  });
  return (view as EditorView | null)?.state.doc.toString() ?? '';
}

async function showDdl(a: TestApp, target: ObjectRef): Promise<void> {
  await a.shell.featureContext.commands.execute('explorer.showDdl', { ref: target });
  await settle();
}

describe('explorer.showDdl', () => {
  it('opens a read-only DDL tab named after the object, for every fixture kind', async () => {
    app = await mountExplorer();
    await openInExplorer(app, CONNECTION_IDS.prodEu);
    const nodes = await app.shell.core.client.schema.objects({
      connectionId: CONNECTION_IDS.prodEu,
      database: 'shop',
      schema: 'public',
    });
    const kinds = [
      'table',
      'view',
      'materializedView',
      'function',
      'procedure',
      'trigger',
      'sequence',
      'type',
    ];
    for (const kind of kinds) {
      const node = nodes.find((n) => n.ref.kind === kind);
      if (!node) throw new Error(`no ${kind} in the fixture`);
      await showDdl(app, node.ref);
      const { sql } = await app.shell.core.client.schema.ddl({ ref: node.ref });
      await eventually(async () => expect(await editorText()).toBe(sql));
      expect(app.shell.tabs.active()?.type).toBe('ddl');
      expect(app.shell.tabs.active()?.title).toBe(node.ref.name);
      expect(
        byTestId('explorer.ddl.editor')?.querySelector('.cm-content')?.getAttribute('contenteditable'),
      ).toBe('false');
    }
    // Eight editors, one after another: more than the default 5 s on a loaded machine.
  }, 20_000);

  it('reuses the tab of an object already shown', async () => {
    app = await mountExplorer();
    await openInExplorer(app, CONNECTION_IDS.prodEu);
    await showDdl(app, ref('orders', 'table'));
    await showDdl(app, ref('orders', 'table'));
    expect(app.shell.workspace.tabs.filter((t) => t.type === 'ddl')).toHaveLength(1);
  });

  it('is the fallback default action for tables, and the default for routines', async () => {
    app = await mountExplorer();
    await openInExplorer(app, CONNECTION_IDS.prodEu);
    (await waitFor('explorer.node.table.public.orders')).dispatchEvent(
      new MouseEvent('dblclick', { bubbles: true }),
    );
    await eventually(() => expect(app?.shell.tabs.active()?.title).toBe('orders'));
    // Functions fold into the "2 views · …" row until it is opened (UI-4a).
    (await waitFor('explorer.node.more.public')).click();
    (await waitFor('explorer.node.function.public.order_total(order_id integer)')).dispatchEvent(
      new MouseEvent('dblclick', { bubbles: true }),
    );
    await eventually(() => expect(app?.shell.tabs.active()?.title).toBe('order_total'));
  });
});

describe('DDL tab actions', () => {
  it('copies the DDL', async () => {
    app = await mountExplorer();
    const writes: string[] = [];
    vi.spyOn(app.shell.platform.clipboard, 'writeText').mockImplementation((text) => {
      writes.push(text);
      return Promise.resolve();
    });
    await openInExplorer(app, CONNECTION_IDS.prodEu);
    await showDdl(app, ref('order_status', 'type'));
    const { sql } = await app.shell.core.client.schema.ddl({ ref: ref('order_status', 'type') });
    await eventually(async () => expect(await editorText()).toBe(sql));
    await click('explorer.ddl.copy');
    expect(writes).toEqual([sql]);
  });

  it('hides "Open in new query tab" until query.newTab exists, then runs it with the SQL', async () => {
    app = await mountExplorer();
    await openInExplorer(app, CONNECTION_IDS.prodEu);
    await showDdl(app, ref('orders', 'table'));
    await editorText();
    expect(byTestId('explorer.ddl.openInQuery')).toBeNull();
    app.unmount();

    const calls: unknown[] = [];
    const query = defineFeature({
      id: 'query',
      commands: [{ id: 'query.newTab', title: 'fixture.hello', run: (args) => void calls.push(args) }],
    });
    app = await mountExplorer({ features: [{ feature: query, applet: 'database' }] });
    await openInExplorer(app, CONNECTION_IDS.prodEu);
    await showDdl(app, ref('orders', 'table'));
    await editorText();
    const { sql } = await app.shell.core.client.schema.ddl({ ref: ref('orders', 'table') });
    await click('explorer.ddl.openInQuery');
    expect(calls).toEqual([{ sql, connectionId: CONNECTION_IDS.prodEu }]);
  });

  it('reloads the DDL on Refresh', async () => {
    app = await mountExplorer();
    await openInExplorer(app, CONNECTION_IDS.prodEu);
    await showDdl(app, ref('order_status', 'type'));
    await eventually(async () => expect(await editorText()).toContain("'pending'"));
    const server = app.mock.state.server(CONNECTION_IDS.prodEu);
    const schema = [...(server.databases.get('shop')?.schemas.values() ?? [])].find(
      (s) => s.name === 'public',
    );
    // Replace the type rather than push: its values array is shared fixture data.
    if (schema)
      schema.types = schema.types.map((t) =>
        t.name === 'order_status' ? { ...t, values: [...t.values, 'archived'] } : t,
      );
    // While it reloads, Copy says why it's disabled; the reason goes once the DDL is back.
    const reason = (): string | null => reasonOf('explorer.ddl.copy');
    expect(reason()).toBeNull();
    byTestId('explorer.ddl.refresh')?.click();
    await nextTick();
    expect(reason()).toBe('Wait for the DDL to load');
    expect(inert('explorer.ddl.copy')).toBe(true);
    await eventually(async () => expect(await editorText()).toContain("'archived'"));
    await eventually(() => expect(reason()).toBeNull());
  });
});
