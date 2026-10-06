import { undo } from '@codemirror/commands';
import { forEachDiagnostic } from '@codemirror/lint';
import type { EditorState } from '@codemirror/state';
import { afterEach, describe, expect, it } from 'vitest';

import { apiOf, mountEditor, press } from './helpers';

afterEach(() => {
  document.body.innerHTML = '';
});

const messages = (state: EditorState): string[] => {
  const found: string[] = [];
  forEachDiagnostic(state, (diagnostic, from, to) => found.push(`${from}-${to}: ${diagnostic.message}`));
  return found;
};

describe('error markers (acceptance criterion 5)', () => {
  it('render an underline, a gutter marker and a hover message', async () => {
    const { view } = await mountEditor({
      modelValue: 'SELECT * FORM t;',
      errorMarkers: [{ from: 9, to: 13, message: 'syntax error at or near "FORM"' }],
    });
    expect(messages(view.state)).toEqual(['9-13: syntax error at or near "FORM"']);
    const underline = view.contentDOM.querySelector('.cm-lintRange-error');
    expect(underline?.textContent).toBe('FORM');
    expect(view.dom.querySelector('.cm-gutter-lint .cm-lint-marker-error')).not.toBeNull();
  });

  it('follow the prop: replaced, clamped to the document and cleared', async () => {
    const { wrapper, view } = await mountEditor({ modelValue: 'SELECT 1;' });
    expect(messages(view.state)).toEqual([]);
    await wrapper.setProps({ errorMarkers: [{ from: 7, to: 99, message: 'bad' }] });
    expect(messages(view.state)).toEqual(['7-9: bad']);
    await wrapper.setProps({ errorMarkers: [] });
    expect(messages(view.state)).toEqual([]);
    expect(view.contentDOM.querySelector('.cm-lintRange-error')).toBeNull();
  });

  it('mark at least one character so an empty range still shows', async () => {
    const { view } = await mountEditor({
      modelValue: 'SELECT',
      errorMarkers: [{ from: 6, to: 6, message: 'end' }],
    });
    expect(messages(view.state)).toEqual(['5-6: end']);
  });
});

describe('revealRange', () => {
  it('selects the range and scrolls it into view', async () => {
    const doc = Array.from({ length: 500 }, (_, i) => `SELECT ${i};`).join('\n');
    const { wrapper, view } = await mountEditor({ modelValue: doc });
    const scrolled: boolean[] = [];
    const original = view.dispatch.bind(view);
    view.dispatch = ((...specs: Parameters<typeof original>) => {
      for (const spec of specs) {
        if ('effects' in spec && spec.effects) scrolled.push(true);
      }
      original(...specs);
    }) as typeof original;
    const from = doc.indexOf('SELECT 450');
    apiOf(wrapper).revealRange(from, from + 10);
    expect(view.state.selection.main).toMatchObject({ from, to: from + 10 });
    expect(scrolled).toEqual([true]);
  });
});

describe('format', () => {
  it('format() emits format', async () => {
    const { wrapper } = await mountEditor({ modelValue: 'select 1' });
    apiOf(wrapper).format();
    expect(wrapper.emitted('format')).toHaveLength(1);
  });

  it('Shift+Alt+F in the editor emits format', async () => {
    const { wrapper, view } = await mountEditor({ modelValue: 'select 1' });
    expect(press(view, 'F', { shift: true, alt: true })).toBe(true);
    expect(wrapper.emitted('format')).toHaveLength(1);
  });

  it('formatWith(fn) replaces the text in one undoable transaction', async () => {
    const { wrapper, view } = await mountEditor({ modelValue: 'select a,b from t' });
    apiOf(wrapper).formatWith((sql) => sql.replace('select', 'SELECT').replace('from', '\nFROM'));
    expect(view.state.doc.toString()).toBe('SELECT a,b \nFROM t');
    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual(['SELECT a,b \nFROM t']);
    undo(view);
    expect(view.state.doc.toString()).toBe('select a,b from t');
  });
});
