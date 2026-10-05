import { insertNewlineAndIndent, undo } from '@codemirror/commands';
import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, describe, expect, it } from 'vitest';
import { defineComponent, h } from 'vue';

import { SqlEditor } from '../index';
import { apiOf, mountEditor, SETTINGS, typeText, viewOf } from './helpers';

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

  it('blocks user edits when readOnly', async () => {
    const { wrapper, view } = await mountEditor({ modelValue: 'SELECT 1;', readOnly: true });
    expect(view.state.readOnly).toBe(true);
    expect(insertNewlineAndIndent(view)).toBe(false);
    expect(view.state.doc.toString()).toBe('SELECT 1;');
    await wrapper.setProps({ readOnly: false });
    expect(view.state.readOnly).toBe(false);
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

  it('emits cursor-change with the offset and selection', async () => {
    const { wrapper, view } = await mountEditor({ modelValue: 'SELECT 1;' });
    view.dispatch({ selection: { anchor: 2, head: 5 } });
    expect(wrapper.emitted('cursor-change')?.at(-1)).toEqual([{ offset: 5, selection: { from: 2, to: 5 } }]);
    view.dispatch({ selection: { anchor: 4 } });
    expect(wrapper.emitted('cursor-change')?.at(-1)).toEqual([{ offset: 4, selection: null }]);
  });
});
