import { afterEach, describe, expect, it, vi } from 'vitest';

import { byTestId, settle, waitFor, type TestApp } from '#app/shell/__tests__/harness';
import {
  click,
  CONNECTION,
  inserted,
  key,
  libraryOf,
  mountSnippets,
  openPanel,
  snippet,
  text,
  type,
  until,
} from './helpers';
import { inert, reasonOf } from '#app/shell/__tests__/tooltip';

// The snippets panel (WP 5.13, SNIP-1): grouping, search, insert through query.insertSnippet, edit, delete, the empty
// state, and library text shown with its control characters escaped.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

describe('snippets panel', () => {
  it('shows the empty state with New snippet', async () => {
    app = await mountSnippets();
    await openPanel(app);
    const empty = await waitFor('snippets.empty');
    expect(empty.textContent).toContain("Type a snippet's prefix in a query to insert it.");
    await click('snippets.panel.new');
    await waitFor('snippets.dialog');
  });

  it("groups this connection's snippets and those for all connections, hiding other connections'", async () => {
    app = await mountSnippets([
      snippet('mine', { connectionId: CONNECTION, name: 'Mine' }),
      snippet('all', { name: 'For all' }),
      snippet('theirs', { connectionId: 'another-connection' }),
    ]);
    await openPanel(app);
    await waitFor('snippets.item.mine');
    expect(text('snippets.group.connection')).toContain('This connection');
    expect(text('snippets.group.global')).toContain('All connections');
    expect(byTestId('snippets.item.all')).not.toBeNull();
    expect(byTestId('snippets.item.theirs')).toBeNull();
    const order = [
      ...document.querySelectorAll('[data-testid^="snippets.group."], [data-testid^="snippets.item."]'),
    ]
      .map((el) => el.getAttribute('data-testid'))
      .filter((id) => !/\.(insert(\.reason)?|edit|delete)$/.test(id ?? ''));
    expect(order).toEqual([
      'snippets.group.connection',
      'snippets.item.mine',
      'snippets.group.global',
      'snippets.item.all',
    ]);
  });

  it('shows the prefix and description, and searches them', async () => {
    app = await mountSnippets([
      snippet('selall', { name: 'Select all', description: 'Every column' }),
      snippet('cnt', { name: 'Count rows' }),
    ]);
    await openPanel(app);
    expect(text('snippets.item.selall')).toContain('Select all');
    expect(text('snippets.item.selall')).toContain('selall');
    expect(text('snippets.item.selall')).toContain('Every column');
    // A snippet's row is its words: no icon tile (UI design pass "Icon tiles").
    expect(byTestId('snippets.item.selall')?.querySelector('[data-slot="icon-tile"]')).toBeNull();
    await type('snippets.panel.search', 'column');
    await until(() => byTestId('snippets.item.cnt') === null);
    expect(byTestId('snippets.item.selall')).not.toBeNull();
    await type('snippets.panel.search', 'nothing like it');
    await until(() => byTestId('snippets.empty') !== null);
    expect(text('snippets.empty')).toContain('No snippet matches “nothing like it”.');
  });

  it('Enter and Insert run query.insertSnippet with the body', async () => {
    app = await mountSnippets([snippet('selall', { body: 'SELECT * FROM ${1:table}' })]);
    await openPanel(app);
    await key('snippets.item.selall', 'Enter');
    await click('snippets.item.selall.insert');
    expect(inserted).toEqual([{ body: 'SELECT * FROM ${1:table}' }, { body: 'SELECT * FROM ${1:table}' }]);
  });

  it('moves between rows with the arrow keys, from the search too', async () => {
    app = await mountSnippets([snippet('a', { name: 'A' }), snippet('b', { name: 'B' })]);
    await openPanel(app);
    await until(() => document.activeElement === byTestId('snippets.panel.search'));
    await key('snippets.panel.search', 'ArrowDown');
    expect(document.activeElement).toBe(byTestId('snippets.item.a'));
    await key('snippets.item.a', 'ArrowDown');
    expect(document.activeElement).toBe(byTestId('snippets.item.b'));
    await key('snippets.item.b', 'ArrowUp');
    expect(document.activeElement).toBe(byTestId('snippets.item.a'));
  });

  it('F2 edits the snippet in the dialog', async () => {
    app = await mountSnippets([snippet('selall', { name: 'Select all' })]);
    await openPanel(app);
    await key('snippets.item.selall', 'F2');
    const name = (await waitFor('snippets.dialog.name')) as HTMLInputElement;
    expect(name.value).toBe('Select all');
  });

  it('Delete asks, then removes the snippet', async () => {
    app = await mountSnippets([snippet('a'), snippet('b')]);
    await openPanel(app);
    const confirm = vi.spyOn(app.shell.featureContext.dialogs, 'confirm').mockResolvedValueOnce(false);
    await key('snippets.item.a', 'Delete');
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ destructive: true }));
    expect((await libraryOf(app)).map((s) => s.id)).toEqual(['a', 'b']);
    confirm.mockResolvedValueOnce(true);
    await click('snippets.item.a.delete');
    await until(async () => (await libraryOf(app!)).length === 1);
    await until(() => byTestId('snippets.item.a') === null);
  });

  it('says why Export is disabled, and drops the reason once there is a snippet to export', async () => {
    app = await mountSnippets([snippet('a')]);
    await openPanel(app);
    await waitFor('snippets.item.a');
    const reason = (): string | null => reasonOf('snippets.panel.export');
    expect(inert('snippets.panel.export')).toBe(false);
    expect(reason()).toBeNull();
    vi.spyOn(app.shell.featureContext.dialogs, 'confirm').mockResolvedValueOnce(true);
    await click('snippets.item.a.delete');
    await until(() => reason() === 'No snippets to export');
    expect(inert('snippets.panel.export')).toBe(true);
  });

  it('says why Insert is disabled without the query editor, and the row’s tab stop reaches it', async () => {
    app = await mountSnippets([snippet('a'), snippet('b')], { queryEditor: false });
    await openPanel(app);
    await waitFor('snippets.item.a');
    const insert = (id: string) => byTestId(`snippets.item.${id}.insert`);
    expect(inert('snippets.item.a.insert')).toBe(true);
    expect(reasonOf('snippets.item.a.insert')).toBe("Inserting needs the query editor, which isn't loaded");
    expect(insert('a')?.getAttribute('tabindex')).toBe('0');
    expect(insert('b')?.getAttribute('tabindex')).toBe('-1');
    app.unmount();

    app = await mountSnippets([snippet('a')]);
    await openPanel(app);
    await waitFor('snippets.item.a');
    expect(reasonOf('snippets.item.a.insert')).toBeNull();
    expect(insert('a')?.getAttribute('tabindex')).toBe('-1');
  });

  it('shows control and bidi characters in library text as escapes', async () => {
    app = await mountSnippets([snippet('x', { name: 'evil\u202Etxt.exe', description: 'a\u0007b' })]);
    await openPanel(app);
    expect(text('snippets.item.x')).toContain('evil\\u{202E}txt.exe');
    expect(text('snippets.item.x')).toContain('a\\u{0007}b');
  });

  it('snippets.new opens the new-snippet dialog', async () => {
    app = await mountSnippets();
    await app.shell.featureContext.commands.execute('snippets.new');
    await waitFor('snippets.dialog');
    expect(((await waitFor('snippets.dialog.name')) as HTMLInputElement).value).toBe('');
    await settle();
  });
});
