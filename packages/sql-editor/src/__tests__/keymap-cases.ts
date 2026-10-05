import { redoDepth, undoDepth } from '@codemirror/commands';
import { searchPanelOpen } from '@codemirror/search';
import { EditorView } from '@codemirror/view';
import { expect } from 'vitest';

import { mountEditor, press } from './helpers';

// The editor keys of spec 03 §7.2, shared by keymap.test.ts (Windows/Linux) and keymap.mac.test.ts (macOS).

type Keys = { key: string; mod?: boolean; shift?: boolean; alt?: boolean; keyCode?: number };

export interface PlatformKeys {
  toggleComment: Keys;
  find: Keys;
  replace: Keys;
  addNextOccurrence: Keys;
  undo: Keys;
  redo: Keys[];
  run: Keys;
  runAll: Keys;
  format: Keys;
}

const send = (view: EditorView, keys: Keys): boolean =>
  press(view, keys.key, { mod: keys.mod, shift: keys.shift, alt: keys.alt, keyCode: keys.keyCode });

export async function checkEditorKeys(keys: PlatformKeys): Promise<void> {
  {
    const { view } = await mountEditor({ modelValue: 'SELECT 1' });
    expect(send(view, keys.toggleComment)).toBe(true);
    expect(view.state.doc.toString()).toBe('-- SELECT 1');
  }
  {
    const { view } = await mountEditor({ modelValue: 'SELECT 1' });
    expect(send(view, keys.find)).toBe(true);
    expect(searchPanelOpen(view.state)).toBe(true);
  }
  {
    const { view } = await mountEditor({ modelValue: 'SELECT 1' });
    expect(send(view, keys.replace)).toBe(true);
    expect(searchPanelOpen(view.state)).toBe(true);
    expect(document.activeElement?.getAttribute('name')).toBe('replace');
  }
  {
    const { view } = await mountEditor({ modelValue: 'a b a b a' });
    view.dispatch({ selection: { anchor: 0, head: 1 } });
    expect(send(view, keys.addNextOccurrence)).toBe(true);
    expect(view.state.selection.ranges.map((r) => [r.from, r.to])).toEqual([
      [0, 1],
      [4, 5],
    ]);
  }
  for (const redoKeys of keys.redo) {
    const { view } = await mountEditor({ modelValue: '' });
    view.dispatch({ changes: { from: 0, insert: 'x' }, userEvent: 'input.type' });
    expect(send(view, keys.undo)).toBe(true);
    expect(view.state.doc.toString()).toBe('');
    expect(undoDepth(view.state)).toBe(0);
    expect(send(view, redoKeys)).toBe(true);
    expect(view.state.doc.toString()).toBe('x');
    expect(redoDepth(view.state)).toBe(0);
  }
  {
    const { wrapper, view } = await mountEditor({ modelValue: 'SELECT 1;' });
    expect(send(view, keys.run)).toBe(true);
    expect(send(view, keys.runAll)).toBe(true);
    expect(send(view, keys.format)).toBe(true);
    expect(wrapper.emitted('run')?.map(([event]) => (event as { mode: string }).mode)).toEqual([
      'statement',
      'all',
    ]);
    expect(wrapper.emitted('format')).toHaveLength(1);
  }
  {
    // Alt-click adds a cursor (03 §7.2).
    const { view } = await mountEditor({ modelValue: 'SELECT 1' });
    const adds = view.state.facet(EditorView.clickAddsSelectionRange);
    expect(adds.some((test) => test(new MouseEvent('mousedown', { altKey: true })))).toBe(true);
    expect(adds.some((test) => test(new MouseEvent('mousedown')))).toBe(false);
  }
}
