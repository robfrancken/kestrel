import { PanelBottom, PanelLeft } from '@lucide/vue';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { byTestId, type TestApp } from '#app/shell/__tests__/harness';
import { defineFeature } from '#app/shell/types';
import { reservedKeys } from '../composables/reserved-keys';
import { controller, editorText, mountQuery, newTab, until } from './helpers';

// WP 10.3 (SQL-16): Vim mode in query tabs, from Settings → Editor → Key bindings. happy-dom reports an X11
// platform, so Mod is Ctrl and these are the Windows and Linux keys.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const content = (): HTMLElement => {
  const el = document.querySelector<HTMLElement>('[data-testid="query.editor"] .cm-content');
  if (!el) throw new Error('No editor');
  return el;
};

/** A bottom panel, so the connection workspace has one and app.toggleBottomPanel is enabled (#563). */
// A sidebar and a bottom panel, as the database applet has (the explorer, the console log): their toggles are on only
// where there is a panel to show (hunt 5, F8), and only then take their chords from Vim.
const workspacePanels = defineFeature({
  id: 'vim-test',
  panels: [
    {
      id: 'vim-test.sidebar',
      location: 'sidebar',
      title: 'vim-test.sidebar',
      icon: PanelLeft,
      component: () => Promise.resolve({ render: () => null }),
    },
    {
      id: 'vim-test.bottom',
      location: 'bottom',
      title: 'vim-test.bottom',
      icon: PanelBottom,
      component: () => Promise.resolve({ render: () => null }),
    },
  ],
});

const vimOn = (): boolean => byTestId('sql-editor.vimStatus') !== null;

function keydown(key: string, init: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent('keydown', {
    key,
    keyCode: /^[a-z]$/i.test(key) ? key.toUpperCase().charCodeAt(0) : 0,
    bubbles: true,
    cancelable: true,
    ...init,
  });
  content().dispatchEvent(event);
  return event;
}

/** Types an ex command on Vim's command line: `:`, the text, Enter. */
function ex(command: string): void {
  keydown(':');
  const input = document.querySelector<HTMLInputElement>('[data-testid="query.editor"] .cm-vim-panel input');
  if (!input) throw new Error('No Vim command line');
  input.value = command;
  input.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true, cancelable: true }),
  );
}

/** A query tab with Vim on, its editor showing `sql`. */
async function vimTab(sql: string, options: Parameters<typeof mountQuery>[0] = {}) {
  app = await mountQuery(options);
  await app.shell.settings.set('editor.keyBindings', 'vim');
  const tab = await newTab(app, { sql });
  await until(() => editorText().includes(sql.split('\n')[0] ?? '') && vimOn());
  return { app, tab };
}

describe('Vim mode in query tabs', () => {
  it('follows the setting live, without remounting the editor or losing the text', async () => {
    app = await mountQuery();
    const tab = await newTab(app, { sql: 'SELECT 1;' });
    await until(() => editorText().includes('SELECT 1;'));
    const editor = document.querySelector('[data-testid="query.editor"] .cm-editor');
    expect(vimOn()).toBe(false);

    await app.shell.settings.set('editor.keyBindings', 'vim');
    await until(vimOn);
    expect(document.querySelector('[data-testid="query.editor"] .cm-editor')).toBe(editor);
    keydown('x');
    await until(() => tab.text.value === 'ELECT 1;');

    await app.shell.settings.set('editor.keyBindings', 'default');
    await until(() => !vimOn());
    expect(document.querySelector('[data-testid="query.editor"] .cm-editor')).toBe(editor);
    expect(tab.text.value).toBe('ELECT 1;');
  });

  it('reserves the chords of enabled app commands, not the editor keys, and follows the overrides', async () => {
    app = await mountQuery({ features: [workspacePanels] });
    await newTab(app);
    const keys = reservedKeys(app.shell);
    expect(keys.value).toEqual(
      expect.arrayContaining([
        'Ctrl+W',
        'Ctrl+T',
        'Ctrl+B',
        'Ctrl+J',
        'Ctrl+S',
        'Ctrl+Shift+Tab',
        'Ctrl+Alt+E',
      ]),
    );
    // The editor's own keys: find, add next occurrence, undo, and run, which the editor emits itself. No command
    // uses CodeMirror's delete line (Mod+Shift+K), so it stays the editor's, as in default mode.
    for (const key of ['Ctrl+F', 'Ctrl+D', 'Ctrl+Z', 'Ctrl+Enter', 'Shift+Alt+F', 'Ctrl+Shift+K'])
      expect(keys.value, key).not.toContain(key);

    await app.shell.settings.set('keymap.overrides', {
      'app.toggleSidebar': null,
      'app.toggleBottomPanel': { key: 'Ctrl+Alt+J' },
    });
    expect(keys.value).not.toContain('Ctrl+B');
    expect(keys.value).not.toContain('Ctrl+J');
    expect(keys.value).toContain('Ctrl+Alt+J');
  });

  it('leaves the bottom panel chord to Vim where the workspace has no bottom panel', async () => {
    app = await mountQuery();
    await newTab(app);
    const keys = reservedKeys(app.shell);
    expect(keys.value).toContain('Ctrl+W');
    expect(keys.value).not.toContain('Ctrl+J');
  });

  it('keeps Ctrl+W for closing the tab, in normal mode, and gives Ctrl+D to Vim', async () => {
    const { app } = await vimTab('SELECT 1;\nSELECT 2;');
    expect(keydown('d', { ctrlKey: true }).defaultPrevented).toBe(true);
    expect(app.shell.tabs.active()?.type).toBe('query');
    expect(keydown('w', { ctrlKey: true }).defaultPrevented).toBe(true);
    await until(() => app.shell.tabs.active() === null);
  });

  it('saves with :w', async () => {
    const { app, tab } = await vimTab('SELECT 1;');
    const prompt = vi.spyOn(app.shell.dialogs, 'prompt').mockResolvedValue('From Vim');
    ex('w');
    await until(() => app.shell.tabs.active()?.title === 'From Vim');
    expect(prompt).toHaveBeenCalledOnce();
    const { queries } = await app.shell.core.client.savedQueries.list();
    expect(queries.find((q) => q.name === 'From Vim')?.sql).toBe('SELECT 1;');
    expect(app.shell.tabs.active()?.id).toBe(tab.id);
  });

  it('closes with :q', async () => {
    const { app } = await vimTab('SELECT 1;');
    ex('q');
    await until(() => app.shell.tabs.active() === null);
  });

  it('closes with :wq and :x only once the save went through', async () => {
    const { app, tab } = await vimTab('SELECT 1;');
    const prompt = vi.spyOn(app.shell.dialogs, 'prompt').mockResolvedValue(null);
    ex('wq');
    await until(() => prompt.mock.calls.length === 1);
    await controller(tab.id);
    expect(app.shell.tabs.active()?.id).toBe(tab.id);

    prompt.mockResolvedValue('Saved then closed');
    ex('x');
    await until(() => app.shell.tabs.active() === null);
    const { queries } = await app.shell.core.client.savedQueries.list();
    expect(queries.some((q) => q.name === 'Saved then closed')).toBe(true);
  });

  it('keeps the tab open when :wq’s save fails', async () => {
    const { app, tab } = await vimTab('SELECT 1;');
    const { commands } = app.shell;
    const execute = commands.execute.bind(commands);
    const spy = vi
      .spyOn(commands, 'execute')
      .mockImplementation((id, args) =>
        id === 'query.save' ? Promise.reject(new Error('disk full')) : execute(id, args),
      );
    ex('wq');
    await until(() => spy.mock.calls.some(([id]) => id === 'query.save'));
    await controller(tab.id);
    expect(spy.mock.calls.map(([id]) => id)).not.toContain('app.closeTab');
    expect(app.shell.tabs.active()?.id).toBe(tab.id);
  });
});
