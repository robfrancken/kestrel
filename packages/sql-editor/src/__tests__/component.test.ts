import { insertNewlineAndIndent, undo } from '@codemirror/commands';
import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h } from 'vue';

import { SQLite } from '@codemirror/lang-sql';
import { language } from '@codemirror/language';

import { schemaProviderFacet } from '../cm/completion/source';
import { sqlDialect } from '../cm/dialects';
import { runHintText } from '../cm/run';
import { SqlEditor } from '../index';
import { apiOf, mountEditor, press, SETTINGS, typeText, viewOf } from './helpers';

afterEach(() => {
  document.body.innerHTML = '';
});

describe('<SqlEditor> component shell', () => {
  it('renders an editor holding the value', async () => {
    const { view } = await mountEditor({ modelValue: 'SELECT 1;' });
    expect(view.state.doc.toString()).toBe('SELECT 1;');
  });

  it('loads the implementation lazily through the exported async component', async () => {
    // VTU can't use an async component as the root, so a host renders it.
    const Host = defineComponent({
      render: () => h(SqlEditor, { modelValue: 'SELECT 2;', dialect: 'mysql', settings: SETTINGS }),
    });
    const wrapper = mount(Host, { attachTo: document.body });
    await flushPromises();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await flushPromises();
    expect(wrapper.find('[data-testid="sql-editor"]').exists()).toBe(true);
    expect(viewOf(document.body).state.doc.toString()).toBe('SELECT 2;');
  });

  it('emits update:modelValue when the user types', async () => {
    const { wrapper, view } = await mountEditor({ modelValue: 'SELECT ' });
    view.dispatch({ selection: { anchor: 7 } });
    typeText(view, '1');
    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual(['SELECT 1']);
  });

  it('keeps undo history when the value is set from outside', async () => {
    const { wrapper, view } = await mountEditor({ modelValue: 'SELECT ' });
    view.dispatch({ selection: { anchor: 7 } });
    typeText(view, '1');
    await wrapper.setProps({ modelValue: 'SELECT 1 FROM t' });
    expect(view.state.doc.toString()).toBe('SELECT 1 FROM t');
    undo(view);
    expect(view.state.doc.toString()).toBe('SELECT 1');
    undo(view);
    expect(view.state.doc.toString()).toBe('SELECT ');
  });

  it('does not echo a value it emitted back as a new change', async () => {
    const { wrapper, view } = await mountEditor({ modelValue: 'a' });
    view.dispatch({ selection: { anchor: 1 } });
    typeText(view, 'b');
    await wrapper.setProps({ modelValue: 'ab' });
    expect(wrapper.emitted('update:modelValue')).toHaveLength(1);
    undo(view);
    expect(view.state.doc.toString()).toBe('a');
  });

  it('does not re-read the document when the host echoes the value it was just given', async () => {
    const { wrapper, view } = await mountEditor({ modelValue: 'a' });
    view.dispatch({ selection: { anchor: 1 } });
    typeText(view, 'b');
    const emitted = wrapper.emitted<[string]>('update:modelValue')?.at(-1)?.[0] ?? '';
    const toString = vi.spyOn(view.state.doc, 'toString');
    await wrapper.setProps({ modelValue: emitted });
    expect(toString).not.toHaveBeenCalled();
  });

  it('emits update:modelValue at most every 100 ms on very large documents, flushing before run', async () => {
    vi.useFakeTimers();
    try {
      const big = 'SELECT 1;\n'.repeat(110_000);
      const { wrapper, view } = await mountEditor({ modelValue: big });
      view.dispatch({ selection: { anchor: 0 } });
      typeText(view, 'a');
      typeText(view, 'b');
      expect(wrapper.emitted('update:modelValue')).toBeUndefined();
      await vi.advanceTimersByTimeAsync(120);
      expect(wrapper.emitted<[string]>('update:modelValue')).toEqual([['ab' + big]]);
      typeText(view, 'c');
      press(view, 'Enter', { mod: true, shift: true });
      expect(wrapper.emitted<[string]>('update:modelValue')?.at(-1)).toEqual(['abc' + big]);
      expect(wrapper.emitted('run')).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(200);
      expect(wrapper.emitted('update:modelValue')).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('blocks user edits when readOnly', async () => {
    const { wrapper, view } = await mountEditor({ modelValue: 'SELECT 1;', readOnly: true });
    expect(view.state.readOnly).toBe(true);
    expect(insertNewlineAndIndent(view)).toBe(false);
    expect(view.state.doc.toString()).toBe('SELECT 1;');
    await wrapper.setProps({ readOnly: false });
    expect(view.state.readOnly).toBe(false);
  });

  // WP 3.6, UI-A: a read-only view with line numbers off showed an empty error-marker gutter.
  it('shows no gutter when readOnly without line numbers, and the lint gutter again when editable', async () => {
    const { wrapper, view } = await mountEditor({
      modelValue: 'SELECT 1;',
      readOnly: true,
      settings: { ...SETTINGS, lineNumbers: false },
    });
    expect(view.dom.querySelector('.cm-gutters')).toBeNull();
    await wrapper.setProps({ readOnly: false });
    expect(view.dom.querySelector('.cm-gutter-lint')).not.toBeNull();
  });

  // WP 3.6, A11Y-5: the editable area has an accessible name, which the host localizes.
  it('names its text area with the label prop, and follows it', async () => {
    const { wrapper, view } = await mountEditor({ modelValue: 'SELECT 1;', label: 'Query editor' });
    expect(view.contentDOM.getAttribute('aria-label')).toBe('Query editor');
    await wrapper.setProps({ label: 'Éditeur' });
    expect(view.contentDOM.getAttribute('aria-label')).toBe('Éditeur');
  });

  it('exposes focus, setCursor, insertText and revealRange', async () => {
    const { wrapper, view } = await mountEditor({ modelValue: 'SELECT 1;' });
    apiOf(wrapper).setCursor(3);
    expect(view.state.selection.main.head).toBe(3);
    apiOf(wrapper).insertText('X');
    expect(view.state.doc.toString()).toBe('SELXECT 1;');
    expect(typeof apiOf(wrapper).focus).toBe('function');
    expect(typeof apiOf(wrapper).revealRange).toBe('function');
  });

  it('runs its own editor commands through exec, so the app can offer them as commands (SQL-10)', async () => {
    const { wrapper, view } = await mountEditor({ modelValue: 'SELECT 1;' });
    const api = apiOf(wrapper);
    expect(api.exec('editor.toggleComment')).toBe(true);
    expect(view.state.doc.toString()).toBe('-- SELECT 1;');
    expect(api.exec('editor.undo')).toBe(true);
    expect(view.state.doc.toString()).toBe('SELECT 1;');
    expect(api.exec('editor.find')).toBe(true);
    expect(view.dom.querySelector('.cm-search')).not.toBeNull();
    expect(api.exec('editor.nope')).toBe(false);
  });

  it('emits cursor-change with the offset and selection', async () => {
    const { wrapper, view } = await mountEditor({ modelValue: 'SELECT 1;' });
    view.dispatch({ selection: { anchor: 2, head: 5 } });
    expect(wrapper.emitted('cursor-change')?.at(-1)).toEqual([{ offset: 5, selection: { from: 2, to: 5 } }]);
    view.dispatch({ selection: { anchor: 4 } });
    expect(wrapper.emitted('cursor-change')?.at(-1)).toEqual([{ offset: 4, selection: null }]);
  });

  it('follows dialect, settings, schemaProvider, hint and phrases props', async () => {
    const { wrapper, view } = await mountEditor({ modelValue: 'SELECT 1;' });
    expect(view.state.facet(sqlDialect)).toBe('postgres');
    await wrapper.setProps({ dialect: 'sqlite' });
    expect(view.state.facet(sqlDialect)).toBe('sqlite');
    expect(view.state.facet(language)).toBe(SQLite.language);

    expect(view.dom.querySelector('.cm-lineNumbers')).not.toBeNull();
    await wrapper.setProps({ settings: { ...SETTINGS, lineNumbers: false, tabSize: 4 } });
    expect(view.dom.querySelector('.cm-lineNumbers')).toBeNull();
    expect(view.state.tabSize).toBe(4);

    const provider = { load: () => Promise.reject(new Error('x')), columns: () => Promise.resolve([]) };
    await wrapper.setProps({ schemaProvider: provider });
    expect(view.state.facet(schemaProviderFacet)).toBe(provider);

    await wrapper.setProps({ noStatementHint: 'Rien ici' });
    expect(view.state.facet(runHintText)).toBe('Rien ici');

    await wrapper.setProps({ phrases: { Find: 'Chercher' } });
    expect(view.state.phrase('Find')).toBe('Chercher');
  });
});
