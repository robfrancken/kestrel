import { afterEach, describe, expect, it, vi } from 'vitest';

import { mountEditor, press } from './helpers';
import { checkEditorKeys } from './keymap-cases';

// CodeMirror reads the platform when it loads, so this file pretends to be a Mac before anything imports it.
vi.hoisted(() => {
  Object.defineProperty(navigator, 'platform', { value: 'MacIntel', configurable: true });
});

afterEach(() => {
  document.body.innerHTML = '';
});

describe('editor keys on macOS (acceptance criterion 7)', () => {
  it('runs every key in the editor section of 03 §7.2', async () => {
    expect(navigator.platform).toBe('MacIntel');
    await checkEditorKeys({
      toggleComment: { key: '/', mod: true },
      find: { key: 'f', mod: true },
      replace: { key: 'f', mod: true, alt: true },
      addNextOccurrence: { key: 'd', mod: true },
      undo: { key: 'z', mod: true },
      redo: [{ key: 'z', mod: true, shift: true }],
      run: { key: 'Enter', mod: true },
      runAll: { key: 'Enter', mod: true, shift: true },
      // ⌥⇧F types 'Ï' on a US Mac layout; the binding must match the physical key.
      format: { key: 'Ï', shift: true, alt: true, keyCode: 70 },
    });
  });

  it('matches an overridden Alt-letter key by its physical key', async () => {
    const { wrapper, view } = await mountEditor({
      modelValue: 'SELECT 1;',
      keymap: { 'query.run': 'Alt+R' },
    });
    expect(press(view, '®', { alt: true, keyCode: 82 })).toBe(true);
    expect(wrapper.emitted('run')).toHaveLength(1);
    expect(press(view, '®', { alt: true, shift: true, keyCode: 82 })).toBe(false);
  });

  it('does not bind the Windows-only keys', async () => {
    const { view } = await mountEditor({ modelValue: 'SELECT 1' });
    expect(press(view, 'h', { mod: true })).toBe(false);
  });
});
