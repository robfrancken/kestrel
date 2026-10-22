import {
  CompletionContext,
  completionStatus,
  currentCompletions,
  startCompletion,
  type Completion,
  type CompletionResult,
} from '@codemirror/autocomplete';
import type { EditorView } from '@codemirror/view';
import { flushPromises } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';

import type { EditorSnippet } from '../api';
import { snippetSource } from '../cm/snippets';
import { apiOf, mountEditor, press, SETTINGS } from './helpers';

// Snippets in the editor (WP 5.13 PR 6, SNIP-1): offered in completion by their prefix, inserted with CodeMirror tab
// stops from completion or from the host (SqlEditorApi.insertSnippet).

const SNIPPETS: EditorSnippet[] = [
  {
    prefix: 'selall',
    name: 'Select all',
    body: 'SELECT ${1:cols} FROM ${2:table} WHERE ${3:cond}',
    description: 'Every column',
  },
  { prefix: 'count', name: 'Count rows', body: 'SELECT count(*) FROM ${1:table}' },
];

/** The editor with `text`, the cursor at its `|`. */
async function editor(text: string, props: { snippets?: EditorSnippet[]; autocomplete?: boolean } = {}) {
  const offset = text.indexOf('|');
  const mounted = await mountEditor({
    modelValue: text.replace('|', ''),
    snippets: props.snippets ?? SNIPPETS,
    settings: { ...SETTINGS, autocomplete: props.autocomplete ?? true },
  });
  mounted.view.dispatch({ selection: { anchor: offset } });
  return mounted;
}

function complete(view: EditorView, explicit = false): CompletionResult | null {
  return snippetSource(new CompletionContext(view.state, view.state.selection.main.head, explicit, view));
}

const labels = (result: CompletionResult | null): string[] => result?.options.map((o) => o.label) ?? [];

/** Accepts `option` as CodeMirror does when the user picks it. */
function accept(view: EditorView, result: CompletionResult, option: Completion): void {
  const to = result.to ?? view.state.selection.main.head;
  if (typeof option.apply !== 'function') throw new Error('a snippet applies through a function');
  option.apply(view, option, result.from, to);
}

describe('snippets in completion', () => {
  it('offers a snippet whose prefix starts with the typed word, without case', async () => {
    const { view } = await editor('SELECT 1; sel|');
    const result = complete(view);
    expect(labels(result)).toEqual(['selall']);
    expect(result?.options[0]).toMatchObject({ detail: 'Select all', info: 'Every column' });
    expect(labels(complete((await editor('SEL|')).view))).toEqual(['selall']);
    expect(complete((await editor('xyz|')).view)).toBeNull();
  });

  it('offers every snippet when asked with nothing typed, and none unasked', async () => {
    const { view } = await editor('|');
    expect(labels(complete(view, true))).toEqual(['selall', 'count']);
    expect(complete(view, false)).toBeNull();
  });

  it('offers nothing inside a string or a comment', async () => {
    expect(complete((await editor("SELECT 'sel|")).view)).toBeNull();
    expect(complete((await editor('SELECT 1 -- sel|')).view)).toBeNull();
    expect(complete((await editor('SELECT 1 /* sel|')).view)).toBeNull();
  });

  it('accepting inserts the body with tab stops', async () => {
    const { view } = await editor('sel|');
    const result = complete(view);
    const option = result?.options[0];
    if (!result || !option) throw new Error('no snippet offered');
    accept(view, result, option);
    const selected = (): string =>
      view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to);
    expect(view.state.doc.toString()).toBe('SELECT cols FROM table WHERE cond');
    expect(selected()).toBe('cols');
    press(view, 'Tab');
    expect(selected()).toBe('table');
    press(view, 'Tab', { shift: true });
    expect(selected()).toBe('cols');
    press(view, 'Tab');
    press(view, 'Tab');
    // Reaching the last stop ends the snippet (CodeMirror's rule): Tab is the editor's own again.
    expect(selected()).toBe('cond');
  });

  it('is in the editor’s own completion, beside the SQL', async () => {
    const { view } = await editor('sel|');
    startCompletion(view);
    await vi.waitFor(() => expect(currentCompletions(view.state).map((o) => o.label)).toContain('selall'));
  });

  it('follows autocomplete off', async () => {
    const { view } = await editor('sel|', { autocomplete: false });
    startCompletion(view);
    await flushPromises();
    expect(completionStatus(view.state)).toBeNull();
  });

  it('takes a new snippets prop at once', async () => {
    const { view, wrapper } = await editor('cou|', { snippets: [] });
    expect(complete(view)).toBeNull();
    await wrapper.setProps({ snippets: SNIPPETS });
    expect(labels(complete(view))).toEqual(['count']);
  });
});

describe('insertSnippet', () => {
  // happy-dom fires selectionchange synchronously when a focused editor draws its selection, which CodeMirror then
  // reads mid-update; a browser fires it later. The focus call is checked, not made.
  const unfocused = (view: EditorView) => vi.spyOn(view, 'focus').mockImplementation(() => undefined);

  it('replaces the selection and selects the first stop', async () => {
    const { view, wrapper } = await editor('SELECT x|');
    view.dispatch({ selection: { anchor: 7, head: 8 } });
    const focus = unfocused(view);
    apiOf(wrapper).insertSnippet('${1:a} + ${2:b}');
    expect(focus).toHaveBeenCalled();
    expect(view.state.doc.toString()).toBe('SELECT a + b');
    expect(view.state.selection.main).toMatchObject({ from: 7, to: 8 });
    press(view, 'Tab');
    expect(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to)).toBe('b');
  });

  it('keeps escaped braces as literal text, so a ${name} parameter survives', async () => {
    const { view, wrapper } = await editor('|');
    unfocused(view);
    apiOf(wrapper).insertSnippet('SELECT * FROM t WHERE id = $\\{id\\}');
    expect(view.state.doc.toString()).toBe('SELECT * FROM t WHERE id = ${id}');
  });

  it('undoes in one step', async () => {
    const { view, wrapper } = await editor('SELECT 1;\n|');
    unfocused(view);
    apiOf(wrapper).insertSnippet('SELECT ${1:x}');
    expect(press(view, 'z', { mod: true })).toBe(true);
    expect(view.state.doc.toString()).toBe('SELECT 1;\n');
  });
});
