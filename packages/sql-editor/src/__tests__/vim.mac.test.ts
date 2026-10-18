import { afterEach, describe, expect, it, vi } from 'vitest';

import { ctrl, keydown, keys, mode, mountVim } from './vim-helpers';

// CodeMirror and the extension read the platform when they load, so this file pretends to be a Mac before anything
// imports them (as keymap.mac.test.ts does).
vi.hoisted(() => {
  Object.defineProperty(navigator, 'platform', { value: 'MacIntel', configurable: true });
});

afterEach(() => {
  document.body.innerHTML = '';
});

describe('Vim keys on macOS', () => {
  it('runs with ⌘↩ in normal mode', async () => {
    expect(navigator.platform).toBe('MacIntel');
    const { wrapper, view } = await mountVim({ modelValue: 'SELECT 1;' });
    expect(keydown(view, 'Enter', { metaKey: true, keyCode: 13 }).defaultPrevented).toBe(true);
    expect(wrapper.emitted('run')).toHaveLength(1);
  });

  it('toggles tab focus with ⇧⌥M, matched by the physical key', async () => {
    const { view } = await mountVim({ modelValue: 'SELECT 1;' });
    keys(view, 'i');
    // ⇧⌥M types 'Â' on a US layout.
    expect(keydown(view, 'Â', { shiftKey: true, altKey: true, keyCode: 77 }).defaultPrevented).toBe(true);
    expect(keydown(view, 'Tab', { keyCode: 9 }).defaultPrevented).toBe(false);
  });

  it('leaves Ctrl+V to Vim: the clipboard is ⌘C, ⌘X and ⌘V', async () => {
    const { view } = await mountVim({ modelValue: 'SELECT 1;' });
    expect(ctrl(view, 'v').defaultPrevented).toBe(true);
    expect(mode(view)).toBe('visual block');
    expect(keydown(view, 'c', { metaKey: true }).defaultPrevented).toBe(false);
  });
});
