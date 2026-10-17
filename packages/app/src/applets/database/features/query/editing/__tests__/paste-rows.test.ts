import { afterEach, describe, expect, it, vi } from 'vitest';

import { byTestId, type TestApp } from '#app/shell/__tests__/harness';
import {
  mountQuery,
  newTab,
  settle,
  until,
  waitFor,
} from '#app/applets/database/features/query/__tests__/helpers';
import { buildMenuModel } from '#app/services/menu';
import { runResult } from './helpers';

// Paste as new rows in an editable query result (database 1.x §4.1, §4.2, DATA-15): ⇧⌘V (Ctrl+Shift+V) with the
// result's grid focused opens the shared preview and Enter stages the rows as inserts; focusing the grid reports
// `focus: 'grid'` and `grid.editable`; and the command never applies in a table tab, where tableBrowser.pasteAsNewRows has the chord.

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
  (await waitFor(`query.result.${resultId}.grid`)).dispatchEvent(
    new FocusEvent('focusin', { bubbles: true }),
  );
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
    const outside = document.createElement('input');
    document.body.append(outside);
    (await waitFor(`query.result.${editable.resultId}.grid`)).dispatchEvent(
      new FocusEvent('focusout', { bubbles: true, relatedTarget: outside }),
    );
    expect(app.shell.context.get('focus')).toBe('other');
    expect(app.shell.commands.enabled('query.pasteAsNewRows')).toBe(false);
    outside.remove();
    const computed = await runResult(app, 'SELECT upper(name) AS shout FROM countries');
    await focusGrid(computed.resultId);
    expect(app.shell.context.get('grid.editable')).toBe(false);
    expect(app.shell.commands.enabled('query.pasteAsNewRows')).toBe(false);
  });
});

describe('⇧⌘V in query tabs only', () => {
  it('is enabled in a query tab with an editable grid focused, never in a table tab, and is in Edit there', async () => {
    app = await mountQuery();
    await newTab(app, {});
    const context = app.shell.context;
    context.set('focus', 'grid');
    context.set('grid.editable', true);
    expect(app.shell.commands.enabled('query.pasteAsNewRows')).toBe(true);
    /** The native Edit menu's roles (no pasteAndMatchStyle, so the chord is free) and commands. */
    const editMenu = (): string[] =>
      buildMenuModel({
        registry: app!.shell.registry,
        commands: app!.shell.commands,
        keymap: app!.shell.keymap.value,
        context: context.view,
        platform: 'darwin',
        t: (key) => key,
      })
        .menus.find((menu) => menu.id === 'app.edit')
        ?.items.flatMap((item) =>
          item.type === 'role' ? [item.role] : item.type === 'command' ? [item.commandId] : [],
        ) ?? [];
    expect(editMenu()).toContain('query.pasteAsNewRows');
    expect(editMenu()).not.toContain('pasteAndMatchStyle');
    // tableBrowser.pasteAsNewRows has the same chord in table tabs: there this one is off and out of Edit.
    context.set('tab.type', 'table');
    expect(app.shell.commands.enabled('query.pasteAsNewRows')).toBe(false);
    expect(editMenu()).not.toContain('query.pasteAsNewRows');
  });
});
