import { searchPanelOpen } from '@codemirror/search';
import { afterEach, describe, expect, it } from 'vitest';

import { toCodeMirrorKey } from '../cm/keymap';
import { mountEditor, press } from './helpers';
import { checkEditorKeys } from './keymap-cases';

afterEach(() => {
  document.body.innerHTML = '';
});

describe('editor keys on Windows and Linux (acceptance criterion 7)', () => {
  it('runs every key in the editor section of 03 §7.2', async () => {
    expect(navigator.platform).not.toMatch(/Mac/);
    await checkEditorKeys({
      toggleComment: { key: '/', mod: true },
      find: { key: 'f', mod: true },
      replace: { key: 'h', mod: true },
      addNextOccurrence: { key: 'd', mod: true },
      undo: { key: 'z', mod: true },
      redo: [
        { key: 'y', mod: true },
        { key: 'z', mod: true, shift: true },
      ],
      run: { key: 'Enter', mod: true },
      runAll: { key: 'Enter', mod: true, shift: true },
      format: { key: 'F', shift: true, alt: true },
    });
  });
});

describe('keymap overrides', () => {
  it('converts KeybindingSpec keys to CodeMirror keys', () => {
    expect(toCodeMirrorKey('Mod+Shift+Enter')).toBe('Mod-Shift-Enter');
    expect(toCodeMirrorKey('Ctrl+Alt+K')).toBe('Ctrl-Alt-k');
    expect(toCodeMirrorKey('Mod++')).toBe('Mod-+');
    expect(toCodeMirrorKey('F5')).toBe('F5');
    expect(toCodeMirrorKey('')).toBeNull();
    expect(toCodeMirrorKey('Cmd+Option+F')).toBe('Meta-Alt-f');
    expect(toCodeMirrorKey('Command+Control+X')).toBe('Meta-Ctrl-x');
    expect(toCodeMirrorKey('Hyper+X')).toBeNull();
    expect(toCodeMirrorKey('Mod+')).toBeNull();
  });

  it('drop a malformed key instead of breaking every other key', async () => {
    const { wrapper, view } = await mountEditor({
      modelValue: 'SELECT 1;',
      keymap: { 'editor.find': 'Hyper+Super+F', 'editor.replace': 'Cmd+Option+H' },
    });
    expect(press(view, 'Enter', { mod: true })).toBe(true);
    expect(wrapper.emitted('run')).toHaveLength(1);
    expect(press(view, '/', { mod: true })).toBe(true);
  });

  it('replace the default: the old key no longer runs (or falls through to anything else)', async () => {
    const { wrapper, view } = await mountEditor({
      modelValue: 'SELECT 1;',
      keymap: { 'query.run': 'Mod+R' },
    });
    expect(press(view, 'Enter', { mod: true })).toBe(false);
    expect(view.state.doc.toString()).toBe('SELECT 1;');
    expect(wrapper.emitted('run')).toBeUndefined();
    expect(press(view, 'r', { mod: true })).toBe(true);
    expect(wrapper.emitted('run')).toHaveLength(1);
  });

  it('replace editor-internal keys too', async () => {
    const { view } = await mountEditor({ modelValue: 'SELECT 1', keymap: { 'editor.find': 'Mod+Shift+F' } });
    expect(press(view, 'f', { mod: true })).toBe(false);
    expect(searchPanelOpen(view.state)).toBe(false);
    expect(press(view, 'F', { mod: true, shift: true })).toBe(true);
    expect(searchPanelOpen(view.state)).toBe(true);
  });

  it('unbind with an empty key, and follow prop changes', async () => {
    const { wrapper, view } = await mountEditor({
      modelValue: 'SELECT 1',
      keymap: { 'editor.toggleComment': '' },
    });
    expect(press(view, '/', { mod: true })).toBe(false);
    expect(view.state.doc.toString()).toBe('SELECT 1');
    await wrapper.setProps({ keymap: {} });
    expect(press(view, '/', { mod: true })).toBe(true);
    expect(view.state.doc.toString()).toBe('-- SELECT 1');
  });

  it('leave other defaults alone', async () => {
    const { wrapper, view } = await mountEditor({
      modelValue: 'SELECT 1;',
      keymap: { 'editor.find': 'Mod+Shift+F' },
    });
    expect(press(view, 'Enter', { mod: true })).toBe(true);
    expect(wrapper.emitted('run')).toHaveLength(1);
  });
});
