import { afterEach, describe, expect, it } from 'vitest';

import type { TestApp } from '#app/shell/__tests__/harness';
import { markersFromMessages, updateMarkers } from '../composables/error-markers';
import type { StatementMessage } from '../composables/run-events';
import { editorText, mountQuery, newTab, settle, until, waitFor } from './helpers';

// WP 2.3 item 5 (SQL-6), acceptance criterion 3: errors with a position mark the editor, the marks clear on the next
// edit of their region, and "Jump to error" reveals it.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const message = (patch: Partial<StatementMessage>): StatementMessage => ({
  index: 0,
  sql: '',
  from: 0,
  to: 0,
  status: 'error',
  durationMs: 1,
  rowsAffected: null,
  notices: [],
  error: null,
  resultId: null,
  command: null,
  ...patch,
});

describe('error markers', () => {
  const text = 'SELECT nope FROM missing_table;';

  it('marks the word at an error position', () => {
    const markers = markersFromMessages(
      [
        message({
          error: {
            code: 'QUERY_ERROR',
            message: 'no such table',
            retryable: false,
            position: { offset: 17, line: 1, column: 18 },
          },
        }),
        message({ index: 1, error: { code: 'QUERY_ERROR', message: 'no position', retryable: false } }),
      ],
      text,
    );
    expect(markers).toEqual([{ from: 17, to: 30, message: 'no such table' }]);
  });

  it('clears a marker when its region is edited and shifts the others', () => {
    const markers = [
      { from: 7, to: 11, message: 'a' },
      { from: 17, to: 30, message: 'b' },
    ];
    // Typing inside "missing_table" clears that marker only.
    const edited = 'SELECT nope FROM missing_tablex;';
    expect(updateMarkers(markers, text, edited)).toEqual([{ from: 7, to: 11, message: 'a' }]);
    // Typing before both shifts them.
    expect(updateMarkers(markers, text, `  ${text}`)).toEqual([
      { from: 9, to: 13, message: 'a' },
      { from: 19, to: 32, message: 'b' },
    ]);
    // Typing after both leaves them.
    expect(updateMarkers(markers, text, `${text} `)).toEqual(markers);
  });

  it('marks the editor after a failed run and jumps to the error', async () => {
    app = await mountQuery();
    const sql = 'SELECT 1 AS a;\nSELECT nope FROM missing_table;';
    const tab = await newTab(app, { sql });
    await waitFor('query.editor');
    await until(() => tab.editor.value !== null && editorText() === sql);
    await app.shell.commands.execute('query.runAll', { tabId: tab.id });
    await until(() => tab.run.value?.finished === true);
    const at = sql.indexOf('missing_table');
    expect(tab.errorMarkers.value).toEqual([
      {
        from: at,
        to: at + 'missing_table'.length,
        message: expect.stringContaining('missing_table') as string,
      },
    ]);
    await settle();
    expect(
      document.querySelector(
        '[data-testid="query.editor"] .cm-lintRange, [data-testid="query.editor"] [class*="error"]',
      ),
    ).not.toBeNull();

    // A real click focuses the button first. Since a new tab focuses its editor (#927), a bare click() would leave the
    // focus there, and happy-dom then fires selectionchange inside the jump's own editor update, which no browser does.
    const jump = await waitFor('query.messages.jump.1');
    jump.focus();
    jump.click();
    await until(() => tab.selection.value?.from === at && tab.selection.value.to === at + 13);

    // Editing elsewhere keeps the marker; editing it clears it.
    tab.setText(`${sql}\n`);
    expect(tab.errorMarkers.value).toHaveLength(1);
    tab.setText(`${sql}\n`.replace('missing_table', 'missing_tables'));
    expect(tab.errorMarkers.value).toEqual([]);
  });
});
