import { afterEach, describe, expect, it, vi } from 'vitest';

import { byTestId, waitFor, type TestApp } from '#app/shell/__tests__/harness';
import {
  choose,
  click,
  CONNECTION,
  libraryOf,
  mountSnippets,
  openPanel,
  snippet,
  text,
  toastsOf,
  until,
} from './helpers';

// Import and export (WP 5.13, SNIP-2). The test app has no native dialogs, so a prompt asks for the path. The mock
// reads its fixture (six snippets, one invalid entry) from a path it never wrote, and keeps written files in memory.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

describe('import', () => {
  it('asks for a scope, adds the file to it and skips taken prefixes, counting both', async () => {
    app = await mountSnippets([snippet('mine', { prefix: 'selall', connectionId: CONNECTION })]);
    await openPanel(app);
    vi.spyOn(app.shell.featureContext.dialogs, 'prompt').mockResolvedValue('/team/snippets.json');
    const toasts = toastsOf(app);
    await click('snippets.panel.import');
    await waitFor('snippets.import.dialog');
    expect(text('snippets.import.dialog')).toContain('6 snippets found.');
    expect(text('snippets.import.dialog')).toContain("1 entry in the file isn't a valid snippet");
    await choose('snippets.import.scope', 'connection');
    await click('snippets.import.confirm');
    await until(async () => (await libraryOf(app!)).length === 6);
    const library = await libraryOf(app);
    expect(library.filter((s) => s.connectionId === CONNECTION)).toHaveLength(6);
    expect(library.filter((s) => s.prefix === 'selall')).toHaveLength(1);
    expect(toasts).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'success',
        title: 'Imported 5 snippets.',
        description: '1 was skipped: its prefix is taken, or the library is full.',
      }),
    );
  });

  it('a cancelled file dialog does nothing', async () => {
    app = await mountSnippets();
    await openPanel(app);
    vi.spyOn(app.shell.featureContext.dialogs, 'prompt').mockResolvedValue(null);
    const toasts = toastsOf(app);
    await click('snippets.panel.import');
    expect(byTestId('snippets.import.dialog')).toBeNull();
    expect(toasts).not.toHaveBeenCalled();
    expect(await libraryOf(app)).toEqual([]);
  });
});

describe('export', () => {
  it('writes the snippets the panel lists, without ids or connections', async () => {
    app = await mountSnippets([
      snippet('mine', { connectionId: CONNECTION, name: 'Mine' }),
      snippet('all', { name: 'All', description: 'For everyone' }),
      snippet('theirs', { connectionId: 'another-connection' }),
    ]);
    await openPanel(app);
    vi.spyOn(app.shell.featureContext.dialogs, 'prompt').mockResolvedValue('/out/snippets.json');
    const toasts = toastsOf(app);
    await click('snippets.panel.export');
    await until(() => toasts.mock.calls.length > 0);
    expect(toasts).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'success', title: 'Exported 2 snippets.' }),
    );
    const written = await app.shell.core.client.snippets.readFile({ path: '/out/snippets.json' });
    expect(written).toEqual({
      snippets: [
        { name: 'Mine', prefix: 'mine', description: '', body: "SELECT 'mine'" },
        { name: 'All', prefix: 'all', description: 'For everyone', body: "SELECT 'all'" },
      ],
      skipped: 0,
    });
  });
});
