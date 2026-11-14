import { afterEach, describe, expect, it, vi } from 'vitest';

import { byTestId, waitFor, type TestApp } from '#app/shell/__tests__/harness';
import { useSettingsStore } from '#app/shell/stores/settings';
import { choose, click, CONNECTION, key, libraryOf, mountSnippets, snippet, type, until } from './helpers';
import { inert } from '#app/shell/__tests__/tooltip';

// The new and edit dialog (WP 5.13, SNIP-1): the contract's limits per field, one prefix per scope, the scope, and
// ⌘↩ to save.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  vi.restoreAllMocks();
});

async function openNew(): Promise<void> {
  await app!.shell.featureContext.commands.execute('snippets.new');
  await waitFor('snippets.dialog');
}

describe('snippet dialog', () => {
  it('saves a new snippet for this connection', async () => {
    app = await mountSnippets();
    await openNew();
    await type('snippets.dialog.name', 'Select all');
    await type('snippets.dialog.prefix', 'selall');
    await choose('snippets.dialog.scope', 'connection');
    await type('snippets.dialog.description', 'Every column');
    await type('snippets.dialog.body', 'SELECT * FROM ${1:table}');
    await click('snippets.dialog.save');
    await until(async () => (await libraryOf(app!)).length === 1);
    expect((await libraryOf(app))[0]).toMatchObject({
      name: 'Select all',
      prefix: 'selall',
      description: 'Every column',
      body: 'SELECT * FROM ${1:table}',
      connectionId: CONNECTION,
    });
    await until(() => byTestId('snippets.dialog') === null);
  });

  it('marks each invalid field and saves nothing', async () => {
    app = await mountSnippets();
    await openNew();
    await type('snippets.dialog.prefix', 'has space');
    await click('snippets.dialog.save');
    for (const field of ['name', 'prefix', 'body']) {
      const input = byTestId(`snippets.dialog.${field}`);
      expect(input?.getAttribute('aria-invalid'), field).toBe('true');
      const described = (input?.getAttribute('aria-describedby') ?? '').split(' ')[0] ?? '';
      expect(document.getElementById(described)?.textContent?.trim(), field).not.toBe('');
    }
    expect(byTestId('snippets.dialog.error.prefix')?.textContent).toContain('A prefix starts with a letter');
    expect(await libraryOf(app)).toEqual([]);
  });

  it('refuses a prefix another snippet uses in the same scope, ignoring case', async () => {
    app = await mountSnippets([snippet('g', { prefix: 'sel' })]);
    await openNew();
    await type('snippets.dialog.name', 'Another');
    await type('snippets.dialog.prefix', 'SEL');
    await type('snippets.dialog.body', 'SELECT 2');
    await click('snippets.dialog.save');
    await until(() => byTestId('snippets.dialog.error.prefix') !== null);
    expect(byTestId('snippets.dialog.error.prefix')?.textContent).toContain('already uses this prefix');
    expect(await libraryOf(app)).toHaveLength(1);
  });

  it('saves with ⌘↩ from the body, and an empty prefix stores none', async () => {
    app = await mountSnippets();
    await openNew();
    await type('snippets.dialog.name', 'Panel only');
    await type('snippets.dialog.body', 'SELECT 1');
    await key('snippets.dialog.body', 'Enter', { metaKey: true });
    await until(async () => (await libraryOf(app!)).length === 1);
    expect((await libraryOf(app))[0]).toMatchObject({ prefix: null, connectionId: null });
  });

  it('edits a snippet in place, keeping its id', async () => {
    app = await mountSnippets([snippet('keep', { name: 'Old' })]);
    await app.shell.featureContext.commands.execute('snippets.show');
    await key('snippets.item.keep', 'F2');
    await type('snippets.dialog.name', 'New');
    await click('snippets.dialog.save');
    await until(async () => (await libraryOf(app!))[0]?.name === 'New');
    expect((await libraryOf(app)).map((s) => s.id)).toEqual(['keep']);
  });

  it('says why Save is disabled while the snippet is being saved, and drops the reason after', async () => {
    app = await mountSnippets();
    await openNew();
    await type('snippets.dialog.name', 'Slow');
    await type('snippets.dialog.body', 'SELECT 1');
    const settings = useSettingsStore();
    const write = settings.set.bind(settings);
    let release = (): void => undefined;
    vi.spyOn(settings, 'set').mockImplementationOnce(
      (...args: Parameters<typeof settings.set>) =>
        new Promise<void>((resolve) => (release = () => void write(...args).then(resolve))),
    );
    expect(byTestId('snippets.dialog.disabledReason')).toBeNull();
    await click('snippets.dialog.save');
    await until(() => byTestId('snippets.dialog.disabledReason') !== null);
    expect(byTestId('snippets.dialog.disabledReason')?.textContent?.trim()).toBe(
      'Wait for the snippet to be saved',
    );
    expect(inert('snippets.dialog.save')).toBe(true);
    release();
    await until(async () => (await libraryOf(app!)).length === 1);
    await until(() => byTestId('snippets.dialog') === null);
  });

  it('Cancel closes without saving', async () => {
    app = await mountSnippets();
    await openNew();
    await type('snippets.dialog.name', 'Draft');
    await click('snippets.dialog.cancel');
    await until(() => byTestId('snippets.dialog') === null);
    expect(await libraryOf(app)).toEqual([]);
  });
});
