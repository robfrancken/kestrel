import { undoDepth } from '@codemirror/commands';
import { getCM } from '@replit/codemirror-vim';
import { flushPromises } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { vimLoader } from '../cm/vim';
import { mountEditor, typeText } from './helpers';
import { ctrl, ex, keydown, keys, mode, mountVim, statusLine, vimReady } from './vim-helpers';

// WP 10.3 (SQL-16): Vim key bindings. happy-dom reports an X11 platform, so these are the Windows and Linux keys;
// Ctrl is the modifier the app and Vim would share there.

// Spied from the start: the first tests prove nothing loads the extension until an editor asks for Vim.
const load = vi.spyOn(vimLoader, 'load');

afterEach(() => {
  document.body.innerHTML = '';
});

describe('loading on demand', () => {
  it('never loads the extension in default mode', async () => {
    const { wrapper, view } = await mountEditor({ modelValue: 'SELECT 1;' });
    await wrapper.setProps({ keymap: { 'query.run': 'Mod+R' }, reservedKeys: ['Ctrl+W'] });
    await flushPromises();
    expect(load).not.toHaveBeenCalled();
    expect(getCM(view)).toBeNull();
  });

  it('loads it once, however many editors use it', async () => {
    const first = await mountVim();
    const second = await mountVim();
    expect(getCM(first.view)).not.toBeNull();
    expect(getCM(second.view)).not.toBeNull();
    expect(load).toHaveBeenCalledTimes(1);
  });
});

describe('editing', () => {
  it('deletes a line with dd and brings it back with u', async () => {
    const { view } = await mountVim({ modelValue: 'SELECT 1;\nSELECT 2;' });
    keydown(view, 'Escape');
    keys(view, 'dd');
    expect(view.state.doc.toString()).toBe('SELECT 2;');
    keys(view, 'u');
    expect(view.state.doc.toString()).toBe('SELECT 1;\nSELECT 2;');
  });

  it('starts in normal mode and shows the mode in a polite status line', async () => {
    const { view } = await mountVim({ modelValue: 'SELECT 1;' });
    const status = statusLine(view);
    expect(status?.getAttribute('role')).toBe('status');
    expect(status?.getAttribute('aria-live')).toBe('polite');
    expect(mode(view)).toBe('normal');
    keys(view, 'i');
    expect(mode(view)).toBe('insert');
    expect(status?.textContent).toMatch(/--\s?INSERT\s?--/);
  });
});

describe('ex commands', () => {
  it.each([
    ['w', 'write'],
    ['write', 'write'],
    ['q', 'quit'],
    ['quit', 'quit'],
    ['wq', 'writeQuit'],
    ['x', 'writeQuit'],
    ['xit', 'writeQuit'],
  ])(':%s emits ex-command %s once', async (command, name) => {
    const { wrapper, view } = await mountVim({ modelValue: 'SELECT 1;' });
    ex(view, command);
    expect(wrapper.emitted('ex-command')).toEqual([[{ name }]]);
  });

  it.each(['!ls', 'r !ls', 'e x', 'r x', 'read x', 'edit x'])(
    ':%s runs nothing, opens nothing and leaves the text alone',
    async (command) => {
      const { wrapper, view } = await mountVim({ modelValue: 'SELECT 1;' });
      ex(view, command);
      expect(wrapper.emitted('ex-command')).toBeUndefined();
      expect(view.state.doc.toString()).toBe('SELECT 1;');
    },
  );

  it('reaches the editor the command was typed in', async () => {
    const first = await mountVim({ modelValue: 'SELECT 1;' });
    const second = await mountVim({ modelValue: 'SELECT 2;' });
    ex(second.view, 'w');
    expect(first.wrapper.emitted('ex-command')).toBeUndefined();
    expect(second.wrapper.emitted('ex-command')).toEqual([[{ name: 'write' }]]);
  });
});

describe('keys the app keeps (E8)', () => {
  it('lets a reserved chord bubble untouched, in normal and insert mode', async () => {
    const seen: boolean[] = [];
    const listener = (event: KeyboardEvent): void => {
      if (event.key === 'w') seen.push(event.defaultPrevented);
    };
    document.addEventListener('keydown', listener);
    try {
      const { view } = await mountVim({ modelValue: 'SELECT one two', reservedKeys: ['Ctrl+W'] });
      expect(ctrl(view, 'w').defaultPrevented).toBe(false);
      keys(view, 'A');
      expect(mode(view)).toBe('insert');
      expect(ctrl(view, 'w').defaultPrevented).toBe(false);
      // Vim's own Ctrl+W (delete the word before the cursor) didn't run.
      expect(view.state.doc.toString()).toBe('SELECT one two');
      expect(seen).toEqual([false, false]);
    } finally {
      document.removeEventListener('keydown', listener);
    }
  });

  it('follows reservedKeys without remounting: an unreserved chord goes to Vim', async () => {
    const { wrapper, view } = await mountVim({ modelValue: 'SELECT 1;', reservedKeys: ['Ctrl+B'] });
    expect(ctrl(view, 'b').defaultPrevented).toBe(false);
    await wrapper.setProps({ reservedKeys: [] });
    await flushPromises();
    expect(ctrl(view, 'b').defaultPrevented).toBe(true);
  });

  it('gives Vim the chords the app doesn’t use, editor keys included', async () => {
    const { view } = await mountVim({ modelValue: 'a b a b', reservedKeys: ['Ctrl+W', 'Ctrl+T'] });
    // Ctrl+D is the editor's "add next occurrence" in default mode; in Vim it scrolls half a page.
    view.dispatch({ selection: { anchor: 0, head: 1 } });
    keydown(view, 'Escape');
    expect(ctrl(view, 'd').defaultPrevented).toBe(true);
    expect(view.state.selection.ranges).toHaveLength(1);
  });

  it('keeps Ctrl+C, Ctrl+X and Ctrl+V for copy, cut and paste, and starts visual block with Ctrl+Q', async () => {
    const { view } = await mountVim({ modelValue: 'SELECT 1;\nSELECT 2;' });
    keys(view, 'v');
    expect(mode(view)).toBe('visual');
    for (const key of ['c', 'x', 'v']) expect(ctrl(view, key).defaultPrevented).toBe(false);
    expect(mode(view)).toBe('visual');
    keydown(view, 'Escape');
    ctrl(view, 'q');
    expect(mode(view)).toBe('visual block');
  });

  it('accepts Mod key specs and ignores malformed ones', async () => {
    const { view } = await mountVim({ modelValue: 'SELECT 1;', reservedKeys: ['Mod+B', 'Hyper+X', ''] });
    expect(ctrl(view, 'b').defaultPrevented).toBe(false);
    keys(view, 'x');
    expect(view.state.doc.toString()).toBe('ELECT 1;');
  });
});

describe('keys that work in every mode', () => {
  it('runs with Mod+Enter in normal and visual mode', async () => {
    const { wrapper, view } = await mountVim({ modelValue: 'SELECT 1;' });
    keydown(view, 'Escape');
    expect(ctrl(view, 'Enter').defaultPrevented).toBe(true);
    keys(view, '0v$');
    expect(mode(view)).toBe('visual');
    ctrl(view, 'Enter');
    expect(wrapper.emitted('run')?.map(([event]) => (event as { mode: string }).mode)).toEqual([
      'statement',
      'selection',
    ]);
  });

  it('runs all and formats in normal mode, and follows the keymap overrides', async () => {
    const { wrapper, view } = await mountVim({ modelValue: 'SELECT 1;', keymap: { 'query.run': 'Mod+R' } });
    ctrl(view, 'Enter', { shiftKey: true });
    keydown(view, 'F', { shiftKey: true, altKey: true, keyCode: 70 });
    expect(wrapper.emitted('format')).toHaveLength(1);
    // Mod+Enter no longer runs; Ctrl+R (Vim's redo otherwise) does.
    ctrl(view, 'Enter');
    ctrl(view, 'r');
    expect(wrapper.emitted('run')?.map(([event]) => (event as { mode: string }).mode)).toEqual([
      'all',
      'statement',
    ]);
  });

  it('toggles tab focus with Ctrl+M, so Tab leaves the editor', async () => {
    const { view } = await mountVim({ modelValue: 'SELECT 1;' });
    keys(view, 'i');
    expect(ctrl(view, 'm', { keyCode: 77 }).defaultPrevented).toBe(true);
    const tab = keydown(view, 'Tab', { keyCode: 9 });
    expect(tab.defaultPrevented).toBe(false);
    expect(view.state.doc.toString()).toBe('SELECT 1;');
  });
});

describe('registers', () => {
  it('yanks to the system clipboard with "+ and "*', async () => {
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    const { view } = await mountVim({ modelValue: 'SELECT 1;\nSELECT 2;' });
    keys(view, '"+yy');
    keys(view, 'j"*yy');
    expect(writeText.mock.calls).toEqual([['SELECT 1;\n'], ['SELECT 2;\n']]);
    writeText.mockRestore();
  });

  it('puts what was copied elsewhere since a linewise yank with "*p and "+p, whole and in the line', async () => {
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    const readText = vi.spyOn(navigator.clipboard, 'readText').mockResolvedValue('SELECT 1;\n');
    const { view } = await mountVim({ modelValue: 'SELECT 1;' });
    keys(view, '"+yy');
    // A word copied in another app; the editor gets the focus back.
    readText.mockResolvedValue('-- pasted');
    view.contentDOM.dispatchEvent(new FocusEvent('focus'));
    await flushPromises();
    keys(view, '$"*p');
    await vi.waitFor(() => expect(view.state.doc.toString()).toBe('SELECT 1;-- pasted'));
    keys(view, '0"+P');
    await vi.waitFor(() => expect(view.state.doc.toString()).toBe('-- pastedSELECT 1;-- pasted'));
    writeText.mockRestore();
    readText.mockRestore();
  });

  it('keeps the unnamed register inside the editor', async () => {
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    const { view } = await mountVim({ modelValue: 'SELECT 1;' });
    keys(view, 'yyp');
    expect(view.state.doc.toString()).toBe('SELECT 1;\nSELECT 1;');
    expect(writeText).not.toHaveBeenCalled();
    writeText.mockRestore();
  });
});

describe('switching at runtime', () => {
  it('keeps the text, the cursor and the undo history both ways', async () => {
    const { wrapper, view } = await mountEditor({ modelValue: 'SELECT 1;' });
    view.dispatch({ selection: { anchor: view.state.doc.length } });
    typeText(view, ' -- one');
    view.dispatch({ selection: { anchor: 3 } });
    const depth = undoDepth(view.state);
    await wrapper.setProps({ keyBindings: 'vim' });
    await vimReady(view);
    expect(view.state.doc.toString()).toBe('SELECT 1; -- one');
    expect(view.state.selection.main.head).toBe(3);
    expect(undoDepth(view.state)).toBe(depth);
    await wrapper.setProps({ keyBindings: 'default' });
    await flushPromises();
    expect(getCM(view)).toBeNull();
    expect(statusLine(view)).toBeNull();
    expect(view.state.doc.toString()).toBe('SELECT 1; -- one');
    expect(view.state.selection.main.head).toBe(3);
    expect(undoDepth(view.state)).toBe(depth);
  });

  it('lets the last change win when loads overlap', async () => {
    const { wrapper, view } = await mountEditor({ modelValue: 'SELECT 1;' });
    await wrapper.setProps({ keyBindings: 'vim' });
    await wrapper.setProps({ keyBindings: 'default' });
    await new Promise((resolve) => setTimeout(resolve, 50));
    await flushPromises();
    expect(getCM(view)).toBeNull();
  });
});
