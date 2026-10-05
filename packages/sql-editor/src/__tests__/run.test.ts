import { EditorSelection } from '@codemirror/state';
import { afterEach, describe, expect, it } from 'vitest';

import type { RunEvent } from '../api';
import { mountEditor, press, type EditorWrapper } from './helpers';

afterEach(() => {
  document.body.innerHTML = '';
});

const SQL = 'SELECT 1;\n\n-- a comment\nSELECT 2\n  FROM t;  -- trailing\n\nSELECT 3';

const hintOf = (wrapper: EditorWrapper): Element | null => wrapper.element as Element | null;

const lastRun = (wrapper: EditorWrapper): RunEvent | undefined =>
  wrapper.emitted<[RunEvent]>('run')?.at(-1)?.[0];

async function runAt(
  doc: string,
  anchor: number,
  head = anchor,
): Promise<{ wrapper: EditorWrapper; event?: RunEvent }> {
  const { wrapper, view } = await mountEditor({ modelValue: doc });
  view.dispatch({ selection: EditorSelection.single(anchor, head) });
  press(view, 'Enter', { mod: true });
  return { wrapper, event: lastRun(wrapper) };
}

/** `sqlOffset` must point at `sql` in the document. */
const expectAnchored = (doc: string, event: RunEvent | undefined): void => {
  expect(event).toBeDefined();
  if (!event) return;
  expect(doc.slice(event.sqlOffset, event.sqlOffset + event.sql.length)).toBe(event.sql);
};

describe('run events (acceptance criterion 1)', () => {
  it('Mod+Enter with a selection emits the selection', async () => {
    const from = SQL.indexOf('SELECT 2');
    const { event } = await runAt(SQL, from, from + 'SELECT 2'.length);
    expect(event).toEqual({ mode: 'selection', sql: 'SELECT 2', sqlOffset: from });
  });

  it('emits a multi-line selection as is, even when selected backwards', async () => {
    const from = SQL.indexOf('SELECT 1');
    const to = SQL.indexOf('FROM t') + 'FROM t'.length;
    const { event } = await runAt(SQL, to, from);
    expect(event).toEqual({ mode: 'selection', sql: SQL.slice(from, to), sqlOffset: from });
  });

  it('Mod+Enter without a selection emits the statement at the cursor', async () => {
    const { event } = await runAt(SQL, SQL.indexOf('FROM'));
    expect(event).toEqual({
      mode: 'statement',
      sql: 'SELECT 2\n  FROM t',
      sqlOffset: SQL.indexOf('SELECT 2'),
    });
  });

  it.each([
    ['the start of a statement', SQL.indexOf('SELECT 2'), 'SELECT 2\n  FROM t'],
    ['the end of a statement, before its delimiter', SQL.indexOf('FROM t') + 6, 'SELECT 2\n  FROM t'],
    ['just after the delimiter', SQL.indexOf('FROM t;') + 7, 'SELECT 2\n  FROM t'],
    ['a trailing comment on the statement line', SQL.indexOf('-- trailing') + 4, 'SELECT 2\n  FROM t'],
    ['the end of the document', SQL.length, 'SELECT 3'],
    ['the start of the document', 0, 'SELECT 1'],
  ])('at %s', async (_name, offset, sql) => {
    const { event } = await runAt(SQL, offset);
    expect(event?.sql).toBe(sql);
    expectAnchored(SQL, event);
  });

  it.each([
    ['a comment line between statements', SQL.indexOf('-- a comment') + 3],
    ['a blank line between statements', SQL.indexOf('\n\n') + 1],
  ])('on %s emits nothing and shows a hint', async (_name, offset) => {
    const { wrapper, event } = await runAt(SQL, offset);
    expect(event).toBeUndefined();
    expect(hintOf(wrapper)?.querySelector('.cm-run-hint')?.textContent).toBe('No statement at the cursor');
  });

  it('uses the host-supplied hint text and hides it on the next change', async () => {
    const { wrapper, view } = await mountEditor({
      modelValue: '\n\nSELECT 1;',
      noStatementHint: 'Nothing to run',
    });
    press(view, 'Enter', { mod: true });
    expect(hintOf(wrapper)?.querySelector('.cm-run-hint')?.textContent).toBe('Nothing to run');
    view.dispatch({ selection: { anchor: 3 } });
    expect(hintOf(wrapper)?.querySelector('.cm-run-hint')).toBeNull();
  });

  it('keeps UTF-16 offsets right with multi-byte text before the cursor', async () => {
    const doc = "SELECT '😀 naïve 🎉';\n-- 👋 commentaire\nSELECT 'é' AS x;";
    const { event } = await runAt(doc, doc.indexOf('AS x'));
    expect(event).toEqual({
      mode: 'statement',
      sql: "SELECT 'é' AS x",
      sqlOffset: doc.indexOf("SELECT 'é'"),
    });
    expectAnchored(doc, event);
  });

  it('keeps UTF-16 offsets right for a selection after multi-byte text', async () => {
    const doc = "SELECT '🎉🎉';\nSELECT 2;";
    const from = doc.indexOf('SELECT 2');
    const { event } = await runAt(doc, from, from + 8);
    expect(event).toEqual({ mode: 'selection', sql: 'SELECT 2', sqlOffset: from });
  });

  it('Mod+Shift+Enter emits the whole document', async () => {
    const { wrapper, view } = await mountEditor({ modelValue: SQL });
    view.dispatch({ selection: { anchor: 3 } });
    press(view, 'Enter', { mod: true, shift: true });
    expect(lastRun(wrapper)).toEqual({ mode: 'all', sql: SQL, sqlOffset: 0 });
  });

  it('uses the statement right after an edit, before the highlight debounce', async () => {
    const { wrapper, view } = await mountEditor({ modelValue: 'SELECT 1;' });
    view.dispatch({ changes: { from: 9, insert: '\nSELECT 22;' }, selection: { anchor: 15 } });
    press(view, 'Enter', { mod: true });
    expect(lastRun(wrapper)).toEqual({ mode: 'statement', sql: 'SELECT 22', sqlOffset: 10 });
  });

  it('runs in a read-only editor', async () => {
    const { wrapper, view } = await mountEditor({ modelValue: 'SELECT 1;', readOnly: true });
    press(view, 'Enter', { mod: true });
    expect(lastRun(wrapper)?.sql).toBe('SELECT 1');
  });
});
