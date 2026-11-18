import { redo, undo } from '@codemirror/commands';
import { replaceAll, SearchQuery, setSearchQuery } from '@codemirror/search';
import { EditorSelection } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { afterEach, describe, expect, it } from 'vitest';

import type { RunEvent, SqlEditorApi } from '../api';
import { apiOf, mountEditor, press, typeText, type EditorWrapper } from './helpers';

// WP 5.17 PR 6 (AI-8): the editor marks the text the AI wrote, so a run that takes in any of it goes with origin `ai`.
// Plan review focus 4, the editor's side: the marks follow every edit, undo and redo, and a change that isn't typing
// (Format, a host sync, find-and-replace, a paste) and replaces marked text passes the mark on to what it inserts.

afterEach(() => {
  document.body.innerHTML = '';
});

const TYPED = 'SELECT 1;\n';
const AI = 'select * from orders;';
const AI_FROM = TYPED.length;
const AI_TO = AI_FROM + AI.length;

interface Mounted {
  wrapper: EditorWrapper;
  view: EditorView;
  api: SqlEditorApi;
}

/** An editor holding `typed`, then AI accepted from a suggestion after it. */
async function withAiText(typed = TYPED): Promise<Mounted> {
  const { wrapper, view } = await mountEditor({ modelValue: typed });
  const api = apiOf(wrapper);
  const choice = api.showSuggestion({ from: typed.length, to: typed.length, text: AI, mode: 'insert' });
  view.contentDOM.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }),
  );
  expect(await choice).toBe('accept');
  expect(view.state.doc.toString()).toBe(typed + AI);
  return { wrapper, view, api };
}

const select = (view: EditorView, from: number, to = from): void =>
  view.dispatch({ selection: EditorSelection.single(from, to) });

const docOf = (view: EditorView): string => view.state.doc.toString();

describe('AI marks (WP 5.17, AI-8)', () => {
  it('mark the text Accept inserts, and only that', async () => {
    const { api } = await withAiText();
    expect(api.aiTextIn(AI_FROM, AI_TO)).toBe(true);
    expect(api.aiTextIn(0, AI_FROM)).toBe(false);
  });

  it('aiTextIn is true for a range that touches one character of a mark, and false beside one', async () => {
    const { api } = await withAiText();
    expect(api.aiTextIn(0, AI_FROM + 1)).toBe(true);
    expect(api.aiTextIn(AI_TO - 1, AI_TO)).toBe(true);
    expect(api.aiTextIn(AI_TO, AI_TO)).toBe(false);
    expect(api.aiTextIn(AI_FROM + 1, 0)).toBe(true);
  });

  it('follow inserts before them', async () => {
    const { view, api } = await withAiText();
    select(view, 0);
    typeText(view, '-- mine\n');
    expect(api.aiTextIn(0, AI_FROM + 8)).toBe(false);
    expect(api.aiTextIn(AI_FROM + 8, AI_FROM + 9)).toBe(true);
  });

  it('survive typing inside them', async () => {
    const { view, api } = await withAiText();
    const inside = AI_FROM + 'select *'.length;
    select(view, inside);
    typeText(view, ', id');
    expect(docOf(view)).toBe(`${TYPED}select *, id from orders;`);
    expect(api.aiTextIn(inside, inside + 4)).toBe(true);
    expect(api.aiTextIn(AI_TO + 3, AI_TO + 4)).toBe(true);
  });

  it('do not grow with typing at their edge', async () => {
    const { view, api } = await withAiText();
    select(view, AI_TO);
    typeText(view, '\nDELETE FROM t;');
    expect(api.aiTextIn(AI_TO, docOf(view).length)).toBe(false);
  });

  it('typing over marked text does not spread the mark to the next line typed', async () => {
    const { view, api } = await withAiText();
    select(view, AI_FROM, AI_TO);
    typeText(view, 'DELETE FROM t;');
    typeText(view, '\nDROP TABLE t;');
    expect(api.aiTextIn(0, docOf(view).length)).toBe(false);
  });

  it('typing over part of the marked text leaves the rest marked', async () => {
    const { view, api } = await withAiText();
    const tail = AI_FROM + 'select * from '.length;
    select(view, tail, AI_TO);
    typeText(view, 'users;');
    expect(api.aiTextIn(AI_FROM, tail)).toBe(true);
    expect(api.aiTextIn(tail, docOf(view).length)).toBe(false);
  });

  it('go with undo and come back with redo', async () => {
    const { view, api } = await withAiText();
    undo(view);
    expect(docOf(view)).toBe(TYPED);
    expect(api.aiTextIn(0, TYPED.length)).toBe(false);
    redo(view);
    expect(docOf(view)).toBe(TYPED + AI);
    expect(api.aiTextIn(AI_FROM, AI_FROM + 1)).toBe(true);
    expect(api.aiTextIn(AI_TO - 1, AI_TO)).toBe(true);
    expect(api.aiTextIn(0, AI_FROM)).toBe(false);
  });

  it('come back when undo restores marked text that was typed over or deleted', async () => {
    const { view, api } = await withAiText();
    select(view, AI_FROM, AI_TO);
    typeText(view, 'x');
    expect(api.aiTextIn(AI_FROM, AI_FROM + 1)).toBe(false);
    undo(view);
    expect(docOf(view)).toBe(TYPED + AI);
    expect(api.aiTextIn(AI_FROM, AI_FROM + 1)).toBe(true);
    expect(api.aiTextIn(AI_TO - 1, AI_TO)).toBe(true);
    redo(view);
    expect(api.aiTextIn(0, docOf(view).length)).toBe(false);
  });

  it('undoing an Accept that replaced typed text leaves the typed text unmarked', async () => {
    const { wrapper, view } = await mountEditor({ modelValue: TYPED });
    const api = apiOf(wrapper);
    const choice = api.showSuggestion({ from: 0, to: 8, text: 'SELECT 2', mode: 'diff' });
    view.contentDOM.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }),
    );
    expect(await choice).toBe('accept');
    expect(api.aiTextIn(0, 8)).toBe(true);
    undo(view);
    expect(docOf(view)).toBe(TYPED);
    expect(api.aiTextIn(0, TYPED.length)).toBe(false);
  });

  describe('a change that is not typing and deletes marked text marks what it inserts: format, a host sync, replace, a paste over it', () => {
    it('Format (formatWith)', async () => {
      const { view, api } = await withAiText();
      api.formatWith((sql) => sql.replace(AI, 'SELECT *\n  FROM orders;'));
      expect(docOf(view)).toBe(`${TYPED}SELECT *\n  FROM orders;`);
      expect(api.aiTextIn(AI_FROM, AI_FROM + 1)).toBe(true);
      expect(api.aiTextIn(docOf(view).length - 1, docOf(view).length)).toBe(true);
      expect(api.aiTextIn(0, AI_FROM)).toBe(false);
    });

    it('a host sync', async () => {
      const { wrapper, view, api } = await withAiText();
      await wrapper.setProps({ modelValue: `${TYPED}SELECT * FROM orders;` });
      expect(docOf(view)).toBe(`${TYPED}SELECT * FROM orders;`);
      expect(api.aiTextIn(AI_FROM, AI_FROM + 1)).toBe(true);
      expect(api.aiTextIn(0, AI_FROM)).toBe(false);
    });

    it('find and replace, and only where it replaced marked text', async () => {
      const { view, api } = await withAiText('-- orders\n');
      view.dispatch({
        effects: setSearchQuery.of(new SearchQuery({ search: 'orders', replace: 'invoices' })),
      });
      expect(replaceAll(view)).toBe(true);
      const doc = docOf(view);
      expect(doc).toBe('-- invoices\nselect * from invoices;');
      const replaced = doc.lastIndexOf('invoices');
      expect(api.aiTextIn(replaced, replaced + 'invoices'.length)).toBe(true);
      expect(api.aiTextIn(0, '-- invoices\n'.length)).toBe(false);
    });

    it('a paste over it', async () => {
      const { view, api } = await withAiText();
      const from = AI_FROM + 'select '.length;
      select(view, from, from + 1);
      paste(view, { 'text/plain': 'id, name' });
      expect(docOf(view)).toBe(`${TYPED}select id, name from orders;`);
      expect(api.aiTextIn(from, from + 'id, name'.length)).toBe(true);
    });
  });

  it('a paste beside marked text, or over typed text, is not marked', async () => {
    const { view, api } = await withAiText();
    select(view, 0, 6);
    paste(view, { 'text/plain': 'DELETE' });
    select(view, AI_TO);
    paste(view, { 'text/plain': '\nDROP TABLE t;' });
    expect(api.aiTextIn(0, AI_FROM)).toBe(false);
    expect(api.aiTextIn(AI_TO, docOf(view).length)).toBe(false);
  });

  it('a drag that moves marked text keeps the mark', async () => {
    const { view, api } = await withAiText();
    // CodeMirror's own drop: one transaction that inserts at the drop point and deletes the dragged text.
    view.dispatch({
      changes: [
        { from: 0, insert: `${AI}\n` },
        { from: AI_FROM, to: AI_TO },
      ],
      userEvent: 'move.drop',
    });
    expect(docOf(view)).toBe(`${AI}\n${TYPED}`);
    expect(api.aiTextIn(0, 1)).toBe(true);
    expect(api.aiTextIn(AI.length + 1, docOf(view).length)).toBe(false);
  });

  const formats: [string, (mounted: Mounted, formatted: string) => void | Promise<void>][] = [
    ['formatWith', (mounted, formatted) => mounted.api.formatWith(() => formatted)],
    [
      'the host, on the format event',
      async (mounted, formatted) => {
        mounted.api.format();
        expect(mounted.wrapper.emitted('format')).toHaveLength(1);
        await mounted.wrapper.setProps({ modelValue: formatted });
      },
    ],
  ];

  it.each(formats)('Accept, then Format (%s), then Run: the run takes in AI text', async (_, format) => {
    const mounted = await withAiText();
    const formatted = 'SELECT 1;\n\nSELECT *\n  FROM orders;';
    await format(mounted, formatted);
    expect(docOf(mounted.view)).toBe(formatted);
    select(mounted.view, formatted.indexOf('FROM'));
    press(mounted.view, 'Enter', { mod: true });
    const run = mounted.wrapper.emitted<[RunEvent]>('run')?.at(-1)?.[0];
    expect(run?.sql).toBe('SELECT *\n  FROM orders');
    if (!run) return;
    expect(mounted.api.aiTextIn(run.sqlOffset, run.sqlOffset + run.sql.length)).toBe(true);
    // The typed statement still runs as typed text.
    expect(mounted.api.aiTextIn(0, 'SELECT 1'.length)).toBe(false);
  });

  it('live as long as the editor: a new editor with the same text has none', async () => {
    await withAiText();
    const { wrapper } = await mountEditor({ modelValue: TYPED + AI });
    expect(apiOf(wrapper).aiTextIn(0, (TYPED + AI).length)).toBe(false);
  });
});

describe('the clipboard flavour (WP 5.17, optional)', () => {
  it('a copy of marked text pasted in another editor is marked; a paste without the flavour is not', async () => {
    const source = await withAiText();
    select(source.view, AI_FROM - 3, AI_FROM + 'select *'.length);
    const data = clipboard(source.view, 'copy');
    expect(data.getData('text/plain')).toBe('1;\nselect *');
    expect(data.getData('application/x-suite-ai-marks')).not.toBe('');

    const { wrapper, view } = await mountEditor({ modelValue: '-- pasted\n' });
    const api = apiOf(wrapper);
    select(view, view.state.doc.length);
    paste(view, data);
    expect(docOf(view)).toBe('-- pasted\n1;\nselect *');
    expect(api.aiTextIn(10, 13)).toBe(false);
    expect(api.aiTextIn(13, 14)).toBe(true);
    expect(api.aiTextIn(13 + 'select *'.length - 1, 13 + 'select *'.length)).toBe(true);

    paste(view, { 'text/plain': '\nselect *' });
    expect(api.aiTextIn(docOf(view).length - 'select *'.length, docOf(view).length)).toBe(false);
  });

  it('a cut carries the flavour too', async () => {
    const source = await withAiText();
    select(source.view, AI_FROM, AI_TO);
    const data = clipboard(source.view, 'cut');
    expect(docOf(source.view)).toBe(TYPED);
    const { wrapper, view } = await mountEditor({ modelValue: '' });
    paste(view, data);
    expect(apiOf(wrapper).aiTextIn(0, AI.length)).toBe(true);
  });

  it('a copy without marked text writes no flavour', async () => {
    const source = await withAiText();
    select(source.view, 0, 6);
    expect(clipboard(source.view, 'copy').getData('application/x-suite-ai-marks')).toBe('');
  });

  it.each([
    ['plain text that no longer matches', 'select * from invoices;'],
    ['a flavour that is not ours', 'select * from orders;', '{"text":1}'],
    ['a flavour that is not JSON', 'select * from orders;', 'nope'],
    ['a mark outside the text', 'select * from orders;', JSON.stringify({ text: AI, marks: [[0, 99]] })],
  ])(
    'ignores the flavour on %s',
    async (_, text, flavour = JSON.stringify({ text: AI, marks: [[0, AI.length]] })) => {
      const { wrapper, view } = await mountEditor({ modelValue: '' });
      paste(view, { 'text/plain': text, 'application/x-suite-ai-marks': flavour });
      expect(docOf(view)).toBe(text);
      expect(apiOf(wrapper).aiTextIn(0, text.length)).toBe(false);
    },
  );
});

// The coordinator's decision (2026-11-02): a query tab's editor unmounts while its tab is off screen, so the host keeps
// a snapshot of the marks and gives it back on mount. The marks come back only onto the same text; changed text is
// all marked, so it asks more, never less.
describe('AI marks across an unmount (WP 5.17)', () => {
  it('aiMarks() exports the marks with the exact text they apply to', async () => {
    const { api } = await withAiText();
    expect(api.aiMarks()).toEqual({ text: TYPED + AI, ranges: [[AI_FROM, AI_TO]] });
  });

  it('an editor without marks exports none', async () => {
    const { wrapper } = await mountEditor({ modelValue: TYPED });
    expect(apiOf(wrapper).aiMarks()).toEqual({ text: TYPED, ranges: [] });
  });

  it('restores the marks on mount when the text is unchanged', async () => {
    const { wrapper: first, api } = await withAiText();
    const snapshot = api.aiMarks();
    first.unmount();
    const { wrapper } = await mountEditor({ modelValue: snapshot.text, aiMarks: snapshot });
    const restored = apiOf(wrapper);
    expect(restored.aiTextIn(AI_FROM, AI_TO)).toBe(true);
    expect(restored.aiTextIn(0, AI_FROM)).toBe(false);
    expect(restored.aiMarks()).toEqual(snapshot);
  });

  it('marks the whole text when it changed while unmounted, so it asks more, never less', async () => {
    const { wrapper: first, api } = await withAiText();
    const snapshot = api.aiMarks();
    first.unmount();
    const changed = `-- edited elsewhere\n${snapshot.text}`;
    const { wrapper } = await mountEditor({ modelValue: changed, aiMarks: snapshot });
    const restored = apiOf(wrapper);
    expect(restored.aiTextIn(0, 1)).toBe(true);
    expect(restored.aiMarks().ranges).toEqual([[0, changed.length]]);
  });

  it('a snapshot without marks marks nothing, even over changed text', async () => {
    const { wrapper } = await mountEditor({ modelValue: 'SELECT 2;', aiMarks: { text: TYPED, ranges: [] } });
    expect(apiOf(wrapper).aiTextIn(0, 9)).toBe(false);
  });

  it('restored marks are not an undo step', async () => {
    const { wrapper: first, api } = await withAiText();
    const snapshot = api.aiMarks();
    first.unmount();
    const { wrapper, view } = await mountEditor({ modelValue: snapshot.text, aiMarks: snapshot });
    undo(view);
    expect(docOf(view)).toBe(snapshot.text);
    expect(apiOf(wrapper).aiTextIn(AI_FROM, AI_TO)).toBe(true);
  });
});

/** A paste on the editor's content, as the browser sends it. */
function paste(view: EditorView, data: DataTransfer | Record<string, string>): void {
  let transfer: DataTransfer;
  if (data instanceof DataTransfer) transfer = data;
  else {
    transfer = new DataTransfer();
    for (const [type, value] of Object.entries(data)) transfer.setData(type, value);
  }
  view.contentDOM.dispatchEvent(
    new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true }),
  );
}

/**
 * A copy or cut on the editor's content; returns what it put on the clipboard. CodeMirror copies only with the page's
 * selection in the editor; the editor isn't focused, since happy-dom's synchronous selectionchange would re-enter it.
 */
function clipboard(view: EditorView, type: 'copy' | 'cut'): DataTransfer {
  document.getSelection()?.collapse(view.contentDOM, 0);
  const data = new DataTransfer();
  view.contentDOM.dispatchEvent(
    new ClipboardEvent(type, { clipboardData: data, bubbles: true, cancelable: true }),
  );
  return data;
}
