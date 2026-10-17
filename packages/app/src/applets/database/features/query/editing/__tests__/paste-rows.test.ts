import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  byTestId,
  CONNECTION_IDS,
  mountTestApp,
  openConnection,
  type TestApp,
} from '#app/shell/__tests__/harness';
import { fixtureCatalog } from '#app/shell/__tests__/fixtures/everything';
import { mountQuery, newTab, settle, until, waitFor } from '#app/applets/database/features/query/__tests__/helpers';
import feature from '#app/applets/database/features/query/feature';
import catalog from '#app/applets/database/features/query/locales/en.json';
import tableBrowser from '#app/applets/database/features/table-browser/feature';
import tableCatalog from '#app/applets/database/features/table-browser/locales/en.json';
import { buildMenuModel } from '#app/services/menu';
import { runResult } from './helpers';

// Paste as new rows in an editable query result (database 1.x §4.1, §4.2, DATA-15): ⇧⌘V (Ctrl+Shift+V) with the
// result's grid focused opens the shared preview and Enter stages the rows as inserts; focusing the grid reports
// `focus: 'grid'` and `grid.editable`; and the two paste-as-new-rows commands never apply in the same context.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const text = (id: string): string => byTestId(id)?.textContent?.replace(/\s+/g, ' ').trim() ?? '';

/** ⇧⌘V: Mod is Ctrl in happy-dom (its user agent isn't a Mac). */
const pasteAsNewRows = (): void => {
  document.dispatchEvent(
    new KeyboardEvent('keydown', {
      key: 'V',
      code: 'KeyV',
      ctrlKey: true,
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    }),
  );
};

async function focusGrid(resultId: string): Promise<void> {
  (await waitFor(`query.result.${resultId}.grid`)).dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
  await settle();
}

describe('paste as new rows in a query result', () => {
  it('opens the preview with ⇧⌘V and stages the rows as inserts with Enter', async () => {
    app = await mountQuery();
    const { resultId, editing } = await runResult(app, 'SELECT * FROM countries');
    vi.spyOn(app.shell.featureContext.platform.clipboard, 'readText').mockResolvedValue(
      'code\tname\nZZ\tZedland\nYY\tWhyland\n',
    );
    await focusGrid(resultId);
    expect(app.shell.commands.enabled('query.pasteAsNewRows')).toBe(true);
    pasteAsNewRows();
    await waitFor('edits.pasteRows');
    expect(text('edits.pasteRows.title')).toBe('Paste 2 rows into countries');
    (await waitFor('edits.pasteRows.map.0')).dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
    );
    await until(() => editing.edits.pending.value === 2);
    const inserts = editing.edits.toRowChanges(['code']).filter((c) => c.op === 'insert');
    expect(inserts.map((c) => c.op === 'insert' && c.values)).toEqual([
      { code: 'ZZ', name: 'Zedland' },
      { code: 'YY', name: 'Whyland' },
    ]);
    await until(() => editing.pastePrompt.value === null);
  });

  it('reports grid focus and whether the result can be edited', async () => {
    app = await mountQuery();
    const editable = await runResult(app, 'SELECT * FROM countries');
    await focusGrid(editable.resultId);
    expect(app.shell.context.get('focus')).toBe('grid');
    expect(app.shell.context.get('grid.editable')).toBe(true);
    const computed = await runResult(app, 'SELECT upper(name) AS shout FROM countries');
    await focusGrid(computed.resultId);
    expect(app.shell.context.get('grid.editable')).toBe(false);
    expect(app.shell.commands.enabled('query.pasteAsNewRows')).toBe(false);
  });
});

describe('⇧⌘V in table and query tabs', () => {
  it('enables exactly one paste-as-new-rows command in each tab type', async () => {
    app = await mountTestApp({
      features: [
        { feature, applet: 'database' },
        { feature: tableBrowser, applet: 'database' },
      ],
      catalogs: [catalog, tableCatalog, fixtureCatalog],
    });
    await openConnection(app, CONNECTION_IDS.localSqlite);
    const both = (): [boolean, boolean] => [
      app!.shell.commands.enabled('tableBrowser.pasteAsNewRows'),
      app!.shell.commands.enabled('query.pasteAsNewRows'),
    ];
    /** The native Edit menu: its roles (no pasteAndMatchStyle, so the chord is free) and commands. */
    const editMenu = (): string[] =>
      buildMenuModel({
        registry: app!.shell.registry,
        commands: app!.shell.commands,
        keymap: app!.shell.keymap.value,
        context: app!.shell.context.view,
        platform: 'darwin',
        t: (key) => key,
      })
        .menus.find((menu) => menu.id === 'app.edit')
        ?.items.flatMap((item) =>
          item.type === 'role' ? [item.role] : item.type === 'command' ? [item.commandId] : [],
        ) ?? [];
    await app.shell.commands.run(
      'tableBrowser.open',
      {
        ref: {
          connectionId: CONNECTION_IDS.localSqlite,
          database: 'main',
          schema: null,
          name: 'countries',
          kind: 'table',
        },
      },
      'api',
    );
    await until(() => app!.shell.context.get('tab.type') === 'table');
    app.shell.context.set('focus', 'grid');
    app.shell.context.set('grid.editable', true);
    expect(both()).toEqual([true, false]);
    expect(editMenu()).toContain('tableBrowser.pasteAsNewRows');
    expect(editMenu()).not.toContain('query.pasteAsNewRows');
    expect(editMenu()).not.toContain('pasteAndMatchStyle');
    await newTab(app, {});
    await until(() => app!.shell.context.get('tab.type') !== 'table');
    app.shell.context.set('focus', 'grid');
    app.shell.context.set('grid.editable', true);
    expect(both()).toEqual([false, true]);
    expect(editMenu()).toContain('query.pasteAsNewRows');
    expect(editMenu()).not.toContain('tableBrowser.pasteAsNewRows');
    // The chord is bound to both; the keymap reports it like Mod+S, and `when` keeps them apart.
    const keymap = app.shell.keymap.value;
    const chord = keymap.chordFor('query.pasteAsNewRows');
    expect(chord && keymap.commandsFor(chord).sort()).toEqual(['query.pasteAsNewRows', 'tableBrowser.pasteAsNewRows']);
  });
});
