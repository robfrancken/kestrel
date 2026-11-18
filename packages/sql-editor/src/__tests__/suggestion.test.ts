import { undo } from '@codemirror/commands';
import type { EditorView } from '@codemirror/view';
import { afterEach, describe, expect, it } from 'vitest';

import type { RunEvent } from '../api';
import { apiOf, mountEditor, press, typeText, type EditorWrapper } from './helpers';
import { keydown, mode, mountVim } from './vim-helpers';

// WP 5.17 PR 6 (AI-6): an AI suggestion shown in the editor, which the user accepts, rejects or asks again for. Accept
// only inserts; nothing in the editor runs while a suggestion shows.

afterEach(() => {
  document.body.innerHTML = '';
});

const SQL = 'SELECT id\n  FROM users\n WHERE active;';

const widget = (view: EditorView): HTMLElement | null =>
  view.dom.querySelector<HTMLElement>('[data-testid="sql-editor.suggestion"]');

const button = (view: EditorView, choice: 'accept' | 'reject' | 'retry'): HTMLButtonElement => {
  const found = view.dom.querySelector<HTMLButtonElement>(`[data-testid="sql-editor.suggestion.${choice}"]`);
  if (!found) throw new Error(`No ${choice} button`);
  return found;
};

const runs = (wrapper: EditorWrapper): RunEvent[] =>
  (wrapper.emitted<[RunEvent]>('run') ?? []).map(([event]) => event);

describe('showSuggestion (WP 5.17, AI-6)', () => {
  it('insert mode shows the text below the line and leaves the document as it is', async () => {
    const { wrapper, view } = await mountEditor({ modelValue: SQL });
    void apiOf(wrapper).showSuggestion({
      from: SQL.length,
      to: SQL.length,
      text: '\nSELECT 2;',
      mode: 'insert',
    });
    expect(view.state.doc.toString()).toBe(SQL);
    expect(widget(view)?.textContent).toContain('SELECT 2;');
    for (const choice of ['accept', 'reject', 'retry'] as const)
      expect(button(view, choice).type).toBe('button');
  });

  it('suggestionShowing is true only while a suggestion shows', async () => {
    const { wrapper, view } = await mountEditor({ modelValue: SQL });
    const api = apiOf(wrapper);
    expect(api.suggestionShowing()).toBe(false);
    const choice = api.showSuggestion({ from: 0, to: 0, text: 'SELECT 2;', mode: 'insert' });
    expect(api.suggestionShowing()).toBe(true);
    button(view, 'reject').click();
    expect(await choice).toBe('reject');
    expect(api.suggestionShowing()).toBe(false);
  });

  it('diff mode strikes the lines it deletes in place and shows the added lines below', async () => {
    const { wrapper, view } = await mountEditor({ modelValue: SQL });
    const text = 'SELECT id, name\n  FROM users\n WHERE active;';
    void apiOf(wrapper).showSuggestion({ from: 0, to: SQL.length, text, mode: 'diff' });
    const struck = [...view.dom.querySelectorAll('.cm-ai-deleted')].map((node) => node.textContent);
    expect(struck).toEqual(['SELECT id']);
    const added = widget(view)?.querySelector('.cm-ai-added')?.textContent;
    expect(added).toBe('SELECT id, name');
    expect(view.state.doc.toString()).toBe(SQL);
  });

  it('Accept replaces the range in one undoable step and runs nothing', async () => {
    const { wrapper, view } = await mountEditor({ modelValue: SQL });
    view.dispatch({ selection: { anchor: SQL.length } });
    typeText(view, ' ');
    const typed = view.state.doc.toString();
    const text = 'SELECT id, name\n  FROM users\n WHERE active;';
    const choice = apiOf(wrapper).showSuggestion({ from: 0, to: SQL.length, text, mode: 'diff' });
    button(view, 'accept').click();
    expect(await choice).toBe('accept');
    expect(view.state.doc.toString()).toBe(`${text} `);
    expect(widget(view)).toBeNull();
    expect(runs(wrapper)).toEqual([]);
    undo(view);
    expect(view.state.doc.toString()).toBe(typed);
  });

  it('Reject leaves the document as it was', async () => {
    const { wrapper, view } = await mountEditor({ modelValue: SQL });
    const choice = apiOf(wrapper).showSuggestion({ from: 0, to: 9, text: 'SELECT *', mode: 'diff' });
    button(view, 'reject').click();
    expect(await choice).toBe('reject');
    expect(view.state.doc.toString()).toBe(SQL);
    expect(widget(view)).toBeNull();
  });

  it('Retry leaves the document as it was and asks for another', async () => {
    const { wrapper, view } = await mountEditor({ modelValue: SQL });
    const choice = apiOf(wrapper).showSuggestion({ from: 0, to: 0, text: '-- hi\n', mode: 'insert' });
    button(view, 'retry').click();
    expect(await choice).toBe('retry');
    expect(view.state.doc.toString()).toBe(SQL);
  });

  it('an edit of the document rejects the suggestion and keeps only the edit', async () => {
    const { wrapper, view } = await mountEditor({ modelValue: SQL });
    const choice = apiOf(wrapper).showSuggestion({ from: 0, to: 9, text: 'SELECT *', mode: 'diff' });
    view.dispatch({ selection: { anchor: SQL.length } });
    typeText(view, '!');
    expect(await choice).toBe('reject');
    expect(view.state.doc.toString()).toBe(`${SQL}!`);
    expect(widget(view)).toBeNull();
  });

  it('a host sync rejects the suggestion too', async () => {
    const { wrapper, view } = await mountEditor({ modelValue: SQL });
    const choice = apiOf(wrapper).showSuggestion({ from: 0, to: 9, text: 'SELECT *', mode: 'diff' });
    await wrapper.setProps({ modelValue: 'SELECT 2' });
    expect(await choice).toBe('reject');
    expect(view.state.doc.toString()).toBe('SELECT 2');
  });

  it.each([
    ['Tab', {}, 'accept', 'SELECT *\n  FROM users\n WHERE active;'],
    ['Escape', {}, 'reject', SQL],
    ['l', { ctrlKey: true }, 'retry', SQL],
  ] as const)('%s chooses %s', async (key, init, expected, doc) => {
    const { wrapper, view } = await mountEditor({ modelValue: SQL });
    const choice = apiOf(wrapper).showSuggestion({ from: 0, to: 9, text: 'SELECT *', mode: 'diff' });
    expect(keydown(view, key, init).defaultPrevented).toBe(true);
    expect(await choice).toBe(expected);
    expect(view.state.doc.toString()).toBe(doc);
  });

  it('Tab indents and Mod+L is left to the app when no suggestion shows', async () => {
    const { view } = await mountEditor({ modelValue: SQL });
    view.dispatch({ selection: { anchor: 0 } });
    keydown(view, 'Tab');
    expect(view.state.doc.toString()).toBe(`  ${SQL}`);
    expect(keydown(view, 'l', { ctrlKey: true }).defaultPrevented).toBe(false);
  });

  it('in Vim mode, Escape rejects the suggestion before Vim sees it', async () => {
    const { wrapper, view } = await mountVim({ modelValue: SQL });
    keydown(view, 'i');
    expect(mode(view)).toBe('insert');
    const choice = apiOf(wrapper).showSuggestion({ from: 0, to: 9, text: 'SELECT *', mode: 'diff' });
    keydown(view, 'Escape');
    expect(await choice).toBe('reject');
    expect(mode(view)).toBe('insert');
  });

  it('Mod+Enter and Mod+Shift+Enter run nothing while a suggestion shows', async () => {
    const { wrapper, view } = await mountEditor({ modelValue: SQL });
    const choice = apiOf(wrapper).showSuggestion({ from: 0, to: 9, text: 'SELECT *', mode: 'diff' });
    press(view, 'Enter', { mod: true });
    press(view, 'Enter', { mod: true, shift: true });
    expect(apiOf(wrapper).exec('query.run')).toBe(true);
    expect(runs(wrapper)).toEqual([]);
    button(view, 'reject').click();
    await choice;
    press(view, 'Enter', { mod: true, shift: true });
    expect(runs(wrapper)).toHaveLength(1);
  });

  it('a new suggestion rejects the one showing', async () => {
    const { wrapper, view } = await mountEditor({ modelValue: SQL });
    const first = apiOf(wrapper).showSuggestion({ from: 0, to: 0, text: 'one', mode: 'insert' });
    const second = apiOf(wrapper).showSuggestion({ from: 0, to: 0, text: 'two', mode: 'insert' });
    expect(await first).toBe('reject');
    expect(widget(view)?.textContent).toContain('two');
    button(view, 'accept').click();
    expect(await second).toBe('accept');
    expect(view.state.doc.toString()).toBe(`two${SQL}`);
  });

  it('shows the suggestion as text, never as HTML', async () => {
    const { wrapper, view } = await mountEditor({ modelValue: '' });
    const text = '<img src=x onerror="alert(1)">';
    void apiOf(wrapper).showSuggestion({ from: 0, to: 0, text, mode: 'insert' });
    expect(widget(view)?.querySelector('img')).toBeNull();
    expect(widget(view)?.textContent).toContain(text);
  });

  it('takes its labels from the phrases prop', async () => {
    const phrases = {
      'AI suggestion': 'KI-Vorschlag',
      Accept: 'Annehmen',
      Reject: 'Ablehnen',
      Retry: 'Nochmal',
    };
    const { wrapper, view } = await mountEditor({ modelValue: SQL, phrases });
    void apiOf(wrapper).showSuggestion({ from: 0, to: 0, text: 'x', mode: 'insert' });
    expect(widget(view)?.getAttribute('aria-label')).toBe('KI-Vorschlag');
    expect(button(view, 'accept').textContent).toBe('Annehmen');
    expect(button(view, 'reject').textContent).toBe('Ablehnen');
    expect(button(view, 'retry').textContent).toBe('Nochmal');
  });

  it('keeps the range inside the document', async () => {
    const { wrapper, view } = await mountEditor({ modelValue: 'SELECT 1' });
    const choice = apiOf(wrapper).showSuggestion({ from: 50, to: -3, text: ';', mode: 'insert' });
    button(view, 'accept').click();
    expect(await choice).toBe('accept');
    expect(view.state.doc.toString()).toBe(';');
  });

  it('rejects at once in a read-only editor', async () => {
    const { wrapper, view } = await mountEditor({ modelValue: SQL, readOnly: true });
    expect(await apiOf(wrapper).showSuggestion({ from: 0, to: 0, text: 'x', mode: 'insert' })).toBe('reject');
    expect(widget(view)).toBeNull();
  });

  it('rejects the suggestion showing when the editor unmounts', async () => {
    const { wrapper } = await mountEditor({ modelValue: SQL });
    const choice = apiOf(wrapper).showSuggestion({ from: 0, to: 0, text: 'x', mode: 'insert' });
    wrapper.unmount();
    expect(await choice).toBe('reject');
  });
});

describe('cursorCoords (WP 5.17)', () => {
  it("gives the cursor's screen position", async () => {
    const { wrapper, view } = await mountEditor({ modelValue: SQL });
    view.dispatch({ selection: { anchor: 3 } });
    const rect = view.coordsAtPos(3);
    const coords = apiOf(wrapper).cursorCoords();
    expect(coords).toEqual(rect && { left: rect.left, top: rect.top, bottom: rect.bottom });
  });
});
