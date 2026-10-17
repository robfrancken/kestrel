import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  click,
  eventually,
  mountTable,
  openTable,
  settle,
  sqliteRef,
  text,
  waitFor,
  type TestApp,
} from './helpers';

// Paste as new rows in a table tab (database 1.x §4.1, DATA-15): ⇧⌘V (Ctrl+Shift+V) with the grid focused reads the
// clipboard and opens the mapping preview; Add stages the rows as inserts in one undo step. The command is off with
// the editor focused and in a table that can't be edited; Mod+V still pastes over cells.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

function clipboard(target: TestApp, value: string) {
  return vi.spyOn(target.shell.featureContext.platform.clipboard, 'readText').mockResolvedValue(value);
}

async function focusGrid(): Promise<void> {
  (await waitFor('tableBrowser.grid')).dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
  await settle();
}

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

describe('paste as new rows in a table tab', () => {
  it('opens the preview with ⇧⌘V and stages the rows as inserts on Add', async () => {
    app = await mountTable();
    const c = await openTable(app, sqliteRef('countries'));
    clipboard(app, 'code\tname\nZZ\tZedland\nYY\tWhyland\n');
    await focusGrid();
    expect(app.shell.commands.enabled('tableBrowser.pasteAsNewRows')).toBe(true);
    pasteAsNewRows();
    await waitFor('edits.pasteRows');
    expect(text('edits.pasteRows.title')).toBe('Paste 2 rows into countries');
    expect(text('edits.pasteRows.add')).toBe('Add 2 rows');
    await click('edits.pasteRows.add');
    await eventually(() => expect(c.edits.pending.value).toBe(2));
    const inserts = c.edits.toRowChanges(['code']).filter((change) => change.op === 'insert');
    expect(inserts.map((change) => change.op === 'insert' && change.values)).toEqual([
      { code: 'ZZ', name: 'Zedland' },
      { code: 'YY', name: 'Whyland' },
    ]);
    await eventually(() => expect(c.pastePrompt.value).toBeNull());
    c.editing.undo();
    expect(c.edits.pending.value).toBe(0);
  });

  it('runs from the menu, also on the empty space below the rows, and Cancel stages nothing', async () => {
    app = await mountTable();
    const c = await openTable(app, sqliteRef('countries'));
    clipboard(app, 'QQ\tQueueland\n');
    const item = c.editing
      .contextMenu({ kind: 'empty' })
      .find((i) => i.type === 'item' && i.id === 'row.pasteAsNewRows');
    expect(item?.type === 'item' && item.label).toBe('Paste as new rows…');
    expect(item?.type === 'item' && item.disabled).toBeFalsy();
    if (item?.type === 'item') item.run();
    await waitFor('edits.pasteRows');
    await click('edits.pasteRows.cancel');
    await eventually(() => expect(c.pastePrompt.value).toBeNull());
    expect(c.edits.pending.value).toBe(0);
    const cell = c.editing.contextMenu({ kind: 'cell', row: 0, column: 'name' });
    expect(cell.some((i) => i.type === 'item' && i.id === 'row.pasteAsNewRows')).toBe(true);
  });

  it('is off with the editor focused and in a table that cannot be edited', async () => {
    app = await mountTable();
    await openTable(app, sqliteRef('countries'));
    await focusGrid();
    app.shell.context.set('focus', 'editor');
    expect(app.shell.commands.enabled('tableBrowser.pasteAsNewRows')).toBe(false);
    const log = await openTable(app, sqliteRef('event_log'));
    await eventually(() => expect(log.notEditable.value).toBe('noKey'));
    await focusGrid();
    expect(app.shell.context.get('focus')).toBe('grid');
    expect(app.shell.commands.enabled('tableBrowser.pasteAsNewRows')).toBe(false);
    const item = log.editing
      .contextMenu({ kind: 'empty' })
      .find((i) => i.type === 'item' && i.id === 'row.pasteAsNewRows');
    expect(item?.type === 'item' && item.disabled).toBe(true);
  });

  it('is in Edit in a table tab, and off and out of Edit in a query tab (query.pasteAsNewRows has the chord there)', async () => {
    app = await mountTable();
    await openTable(app, sqliteRef('countries'));
    await focusGrid();
    const context = app.shell.context;
    const inEdit = (): boolean =>
      app!.shell.registry.menus.some(
        (m) =>
          m.menu === 'app.edit' &&
          m.command === 'tableBrowser.pasteAsNewRows' &&
          (m.when?.(context.view) ?? true),
      );
    expect(app.shell.commands.enabled('tableBrowser.pasteAsNewRows')).toBe(true);
    expect(inEdit()).toBe(true);
    context.set('tab.type', 'query');
    expect(app.shell.commands.enabled('tableBrowser.pasteAsNewRows')).toBe(false);
    expect(inEdit()).toBe(false);
  });

  it('is off once focus leaves the grid, for the row detail panel or the preview', async () => {
    app = await mountTable();
    await openTable(app, sqliteRef('countries'));
    await focusGrid();
    expect(app.shell.commands.enabled('tableBrowser.pasteAsNewRows')).toBe(true);
    const outside = document.createElement('input');
    document.body.append(outside);
    (await waitFor('tableBrowser.grid')).dispatchEvent(
      new FocusEvent('focusout', { bubbles: true, relatedTarget: outside }),
    );
    expect(app.shell.context.get('focus')).toBe('other');
    expect(app.shell.commands.enabled('tableBrowser.pasteAsNewRows')).toBe(false);
    outside.remove();
  });

  it('refuses a clipboard of more than 10,000 rows with its count', async () => {
    app = await mountTable();
    const c = await openTable(app, sqliteRef('countries'));
    clipboard(app, Array.from({ length: 12_000 }, (_, i) => `C${i}\tName ${i}`).join('\n'));
    await c.editing.pasteAsNewRows();
    await waitFor('edits.pasteRows.tooMany');
    expect(text('edits.pasteRows.tooMany')).toContain('12,000');
  });
});
