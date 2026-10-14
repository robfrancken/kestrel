import { afterEach, describe, expect, it, vi } from 'vitest';

import type { TestApp } from '#app/shell/__tests__/harness';
import {
  mountQuery,
  newTab,
  settle,
  until,
  waitFor,
} from '#app/applets/database/features/query/__tests__/helpers';
import { findResultEditing } from '../use-result-editing';

// Mod+S (WP 3.1 acceptance criterion 3): with pending result edits it opens their review; without, it saves the
// query.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

/** Mod is Ctrl in happy-dom (its user agent isn't a Mac). */
const modS = (): void => {
  document.dispatchEvent(
    new KeyboardEvent('keydown', { key: 's', code: 'KeyS', ctrlKey: true, bubbles: true, cancelable: true }),
  );
};

async function editableResult(a: TestApp) {
  const tab = await newTab(a, { sql: 'SELECT * FROM countries' });
  await a.shell.commands.execute('query.runAll', { tabId: tab.id });
  await until(() => tab.run.value?.finished === true);
  const resultId = tab.run.value?.results[0]?.info.resultId ?? '';
  await waitFor(`query.result.${resultId}`);
  await until(() => findResultEditing(resultId) !== undefined);
  const editing = findResultEditing(resultId);
  if (!editing) throw new Error('no editing controller');
  await editing.source.value.ensureRange(0, 5);
  return { tab, editing };
}

describe('Mod+S', () => {
  it('opens the review of pending result edits', async () => {
    app = await mountQuery();
    const { editing } = await editableResult(app);
    const run = vi.spyOn(app.shell.commands, 'run');
    editing.onEdit({ row: 0, column: 'name', value: 'Saved with Mod+S' });
    await settle();
    modS();
    await waitFor('edits.review');
    expect(editing.review.open.value).toBe(true);
    expect(run).toHaveBeenCalledWith('query.commitEdits', undefined, 'keybinding');
    expect(run).not.toHaveBeenCalledWith('query.save', undefined, 'keybinding');
  });

  it('saves the query when nothing is pending', async () => {
    app = await mountQuery();
    const { editing } = await editableResult(app);
    const run = vi.spyOn(app.shell.commands, 'run');
    modS();
    await settle();
    expect(run).toHaveBeenCalledWith('query.save', undefined, 'keybinding');
    expect(editing.review.open.value).toBe(false);
  });
});
