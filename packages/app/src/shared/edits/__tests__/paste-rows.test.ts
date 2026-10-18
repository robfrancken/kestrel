import type { CellValue } from '@suite/contracts';
import { parseClipboard } from '@suite/grid';
import { describe, expect, it, vi } from 'vitest';

import { parseCellText } from '../paste';
import {
  addableRows,
  clipboardText,
  displayOrder,
  MAX_PASTE_ROWS,
  pasteRowsLabels,
  planPaste,
  remap,
  stagePaste,
  visibleEditColumns,
  type PastePlan,
} from '../paste-rows';
import { createEditStore, type EditColumn } from '../store';

// Paste as new rows (database 1.x §4.1, §4.5, DATA-15, review focus 10): header detection, mapping by name and by
// position (database-filled columns skipped first when the clipboard is narrower), parse errors, ragged lines, the
// 10,000-row cap checked before any cell is parsed, and staging the valid rows as inserts in one undo step.

vi.mock('../paste', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../paste')>();
  return { ...actual, parseCellText: vi.fn(actual.parseCellText) };
});

const VISIBLE: EditColumn[] = [
  { key: 'id', name: 'id', kind: 'number', nullable: false, autoIncrement: true, hasDefault: true },
  { key: 'name', name: 'name', kind: 'text', nullable: false },
  { key: 'email', name: 'email', kind: 'text', nullable: false },
  { key: 'score', name: 'score', kind: 'number', nullable: true },
];

const SOURCE: CellValue[][] = [
  [1, 'Ada', 'ada@example.com', 3],
  [2, 'Grace', 'grace@example.com', null],
];

const store = () =>
  createEditStore({ columns: () => VISIBLE, rowCount: () => SOURCE.length, row: (i) => SOURCE[i] });

function ready(plan: PastePlan): Extract<PastePlan, { status: 'ready' }> {
  if (plan.status !== 'ready') throw new Error(`expected a ready plan, got ${plan.status}`);
  return plan;
}

const targets = (plan: PastePlan) => ready(plan).columns.map((c) => c.target);

describe('header detection', () => {
  it('is ticked when every cell of the first line names a visible column, in any case', () => {
    const plan = ready(
      planPaste(
        [
          ['name', 'EMAIL'],
          ['Linus', 'linus@example.com'],
        ],
        VISIBLE,
      ),
    );
    expect(plan.header).toBe(true);
    expect(plan.columns.map((c) => c.heading)).toEqual(['name', 'EMAIL']);
    expect(plan.rows).toHaveLength(1);
  });

  it('is not ticked when a cell of the first line is data', () => {
    const plan = ready(planPaste([['Linus', 'linus@example.com']], VISIBLE));
    expect(plan.header).toBe(false);
    expect(plan.columns.map((c) => c.heading)).toEqual([null, null]);
    expect(plan.rows).toHaveLength(1);
  });
});

describe('mapping', () => {
  it('maps by name with a header, and an unmatched heading to Skip', () => {
    const plan = planPaste(
      [
        ['email', 'nickname', 'name'],
        ['l@x', 'Lin', 'Linus'],
      ],
      VISIBLE,
      true,
    );
    expect(targets(plan)).toEqual(['email', null, 'name']);
  });

  it('maps a repeated heading once', () => {
    expect(
      targets(
        planPaste(
          [
            ['name', 'name'],
            ['a', 'b'],
          ],
          VISIBLE,
          true,
        ),
      ),
    ).toEqual(['name', null]);
  });

  it('maps by position, skipping auto-increment columns when the clipboard has fewer columns', () => {
    const plan = ready(planPaste([['Linus', 'l@x', '5']], VISIBLE));
    expect(targets(plan)).toEqual(['name', 'email', 'score']);
    expect(plan.columns.some((c) => c.databaseFills)).toBe(false);
  });

  it('lines every column up with equal counts, but leaves the one the database fills to Skip with the note', () => {
    const plan = ready(planPaste([['7', 'Linus', 'l@x', '5']], VISIBLE));
    expect(targets(plan)).toEqual([null, 'name', 'email', 'score']);
    expect(plan.columns.map((c) => c.match)).toEqual(['id', 'name', 'email', 'score']);
    expect(plan.columns.map((c) => c.databaseFills)).toEqual([true, false, false, false]);
  });

  it('leaves a header naming an auto-increment column to Skip with the note (spec example)', () => {
    const plan = ready(
      planPaste(
        [
          ['name', 'email', 'id'],
          ['Linus', 'l@x', '9'],
        ],
        VISIBLE,
      ),
    );
    expect(targets(plan)).toEqual(['name', 'email', null]);
    expect(plan.columns[2]).toMatchObject({ heading: 'id', match: 'id', databaseFills: true });
  });

  it('skips generated columns like auto-increment ones', () => {
    const visible: EditColumn[] = [
      { key: 'a', name: 'a', kind: 'text', nullable: true },
      { key: 'total', name: 'total', kind: 'number', nullable: true, editable: false },
      { key: 'b', name: 'b', kind: 'text', nullable: true },
    ];
    expect(targets(planPaste([['x', 'y']], visible))).toEqual(['a', 'b']);
  });

  it('maps extra clipboard columns to Skip', () => {
    expect(targets(planPaste([['1', 'a', 'b', '2', 'extra']], VISIBLE))).toEqual([
      null,
      'name',
      'email',
      'score',
      null,
    ]);
  });

  it('remaps one column, unmapping any other column with that target, and re-checks the cells', () => {
    const plan = ready(planPaste([['Linus', 'l@x', 'five']], VISIBLE));
    expect(plan.rows[0]?.errors).toEqual([{ column: 'score', code: 'invalidNumber' }]);
    const skipped = ready(remap(plan, 2, null));
    expect(targets(skipped)).toEqual(['name', 'email', null]);
    expect(skipped.rows[0]?.errors).toEqual([]);
    const swapped = ready(remap(plan, 2, 'name'));
    expect(targets(swapped)).toEqual([null, 'email', 'name']);
    expect(ready(remap(plan, 0, 'id')).columns[0]).toMatchObject({ target: 'id', databaseFills: true });
    expect(ready(remap(plan, 0, 'score')).columns[0]?.databaseFills).toBe(false);
  });
});

describe('parsing', () => {
  it('lists rows with errors and keeps the valid ones', () => {
    const plan = ready(
      planPaste(
        [
          ['Linus', 'l@x', 'five'],
          ['Ken', 'k@x', '6'],
          ['', 'e@x', '1'],
        ],
        VISIBLE,
      ),
    );
    expect(plan.rows.map((r) => r.errors)).toEqual([
      [{ column: 'score', code: 'invalidNumber' }],
      [],
      [], // empty text is '' in a text column
    ]);
    expect(addableRows(plan)).toHaveLength(2);
  });

  it('counts short lines, whose missing cells are left out of the insert', () => {
    const plan = ready(planPaste([['Linus', 'l@x', '5'], ['Ken'], ['Bjarne', 'b@x']], VISIBLE));
    expect(plan.short).toBe(2);
    expect(plan.rows[1]?.errors).toEqual([]);
  });

  it('refuses more than 10,000 rows before parsing any cell', () => {
    vi.mocked(parseCellText).mockClear();
    const matrix = Array.from({ length: MAX_PASTE_ROWS + 1 }, (_, i) => [`n${i}`, `e${i}`, String(i)]);
    expect(planPaste(matrix, VISIBLE)).toEqual({ status: 'tooMany', rows: 10_001 });
    expect(parseCellText).not.toHaveBeenCalled();
    // A header line doesn't count.
    const withHeader = [['name', 'email', 'score'], ...matrix.slice(1)];
    expect(planPaste(withHeader, VISIBLE).status).toBe('ready');
  });

  it('is empty without data rows', () => {
    expect(planPaste([], VISIBLE)).toEqual({ status: 'empty' });
    expect(planPaste([['name', 'email']], VISIBLE)).toEqual({ status: 'empty' });
  });

  it('plans what the grid parses from a spreadsheet copy', () => {
    const { matrix } = parseClipboard('name\temail\nLinus\tl@x\nKen\tk@x\n');
    expect(ready(planPaste(matrix, VISIBLE)).rows).toHaveLength(2);
  });
});

describe('stagePaste', () => {
  it('stages the valid rows as inserts with the mapped values only, as one undo step', () => {
    const edits = store();
    const kept = edits.insert({ name: 'Kept' });
    const plan = ready(
      planPaste(
        [
          ['score', 'nickname', 'name', 'email'],
          ['1', 'L', 'Linus', 'l@x'],
          ['x', 'K', 'Ken', 'k@x'],
          ['3', 'B', 'Bjarne'],
        ],
        VISIBLE,
        true,
      ),
    );
    expect(stagePaste(edits, plan)).toEqual({ added: 2, skipped: 1 });
    expect(edits.pending.value).toBe(3);
    expect(edits.state.value.inserted).toEqual([kept, kept + 1, kept + 2]);
    const inserts = edits.toRowChanges(['id']).filter((c) => c.op === 'insert');
    expect(inserts.map((c) => c.op === 'insert' && c.values)).toEqual([
      { name: 'Kept' },
      { score: 1, name: 'Linus', email: 'l@x' },
      { score: 3, name: 'Bjarne' },
    ]);
    expect(edits.undo()).toBe(true);
    expect(edits.pending.value).toBe(1);
  });

  it('adds nothing when no column is mapped', () => {
    const edits = store();
    const plan = ready(remap(ready(planPaste([['a']], VISIBLE)), 0, null));
    expect(addableRows(plan)).toEqual([]);
    expect(stagePaste(edits, plan)).toEqual({ added: 0, skipped: 0 });
    expect(edits.canUndo.value).toBe(false);
  });
});

describe('pasteRowsLabels', () => {
  it("reads every label from the owner's catalog, with counts formatted and passed for plural forms", () => {
    const calls: [string, Record<string, unknown> | undefined, number | undefined][] = [];
    const t = (key: string, params?: Record<string, unknown>, plural?: number): string => {
      calls.push([key, params, plural]);
      return `${key}${params ? JSON.stringify(params) : ''}`;
    };
    const labels = pasteRowsLabels(t, 'owner.pasteRows');
    expect(labels.header).toBe('owner.pasteRows.header');
    expect(labels.add(12_345)).toBe('owner.pasteRows.add{"count":"12,345"}');
    expect(calls.at(-1)?.[2]).toBe(12_345);
    expect(labels.title(2, 'people')).toBe('owner.pasteRows.title{"count":"2","table":"people"}');
    expect(labels.error(4, 'email', 'required')).toBe(
      'owner.pasteRows.error{"line":"4","column":"email","reason":"owner.pasteRows.reason.required"}',
    );
  });
});

describe('visibleEditColumns', () => {
  it("is the grid's visible columns in display order, pinned first, as the store's columns", () => {
    const grid = [
      { key: 'id', name: 'id', typeName: 'integer', kind: 'number' as const },
      { key: 'name', name: 'name', typeName: 'text', kind: 'text' as const, hidden: true },
      { key: 'email', name: 'email', typeName: 'text', kind: 'text' as const },
      { key: 'score', name: 'score', typeName: 'integer', kind: 'number' as const, pinned: true },
      { key: 'gone', name: 'gone', typeName: 'text', kind: 'text' as const },
    ];
    expect(displayOrder(grid)).toEqual(['score', 'id', 'email', 'gone']);
    expect(visibleEditColumns(store(), grid).map((c) => c.key)).toEqual(['score', 'id', 'email']);
  });
});

describe('clipboardText', () => {
  it('is the clipboard text, or null after reporting a failure', async () => {
    const failed = vi.fn();
    expect(await clipboardText({ readText: () => Promise.resolve('a\tb') }, failed)).toBe('a\tb');
    expect(failed).not.toHaveBeenCalled();
    expect(await clipboardText({ readText: () => Promise.reject(new Error('denied')) }, failed)).toBeNull();
    expect(failed).toHaveBeenCalledTimes(1);
  });
});
