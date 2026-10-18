import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { afterEach, describe, expect, it } from 'vitest';
import { nextTick } from 'vue';

import PasteRowsDialog from '../PasteRowsDialog.vue';
import type { PastePlan, PasteRowsLabels } from '../paste-rows';
import type { EditColumn } from '../store';

// The paste-as-new-rows preview (database 1.x §4.1, DATA-15): the header checkbox re-plans, a select remaps, the
// counts follow, and Enter accepts (⇧⌘V, Enter is the fast path).

const LABELS: PasteRowsLabels = {
  title: (count, table) => `Paste ${count} rows into ${table}`,
  description: 'Choose where each clipboard column goes.',
  header: 'First row is a header',
  clipboardColumn: 'Clipboard column',
  column: 'Column',
  skip: 'Skip',
  unnamed: (n) => `Column ${n}`,
  databaseFills: (column) => `The database usually fills ${column} in`,
  preview: 'Preview',
  invalid: "Doesn't parse",
  errors: (count) => `${count} rows with errors are skipped:`,
  error: (line, column, code) => `Line ${line}, ${column}: ${code}`,
  short: (count) => `${count} rows are short`,
  tooMany: (count) => `${count.toLocaleString('en')} rows is too many`,
  empty: 'Nothing to paste',
  cancel: 'Cancel',
  add: (count) => `Add ${count} rows`,
};

const VISIBLE: EditColumn[] = [
  { key: 'id', name: 'id', kind: 'number', nullable: false, autoIncrement: true },
  { key: 'name', name: 'name', kind: 'text', nullable: false },
  { key: 'score', name: 'score', kind: 'number', nullable: true },
];

const wrappers: VueWrapper[] = [];
afterEach(() => {
  while (wrappers.length) wrappers.pop()?.unmount();
});

const byTestId = (id: string) => document.body.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const text = (id: string) => byTestId(id)?.textContent?.replace(/\s+/g, ' ').trim() ?? '';

async function settle(): Promise<void> {
  await flushPromises();
  for (let i = 0; i < 3; i++) await nextTick();
}

async function open(clipboard: string) {
  const wrapper = mount(PasteRowsDialog, {
    props: { open: true, text: clipboard, visible: VISIBLE, table: 'people', labels: LABELS },
    attachTo: document.body,
  });
  wrappers.push(wrapper);
  await settle();
  return wrapper;
}

const added = (wrapper: VueWrapper): PastePlan[] =>
  (wrapper.emitted('add') ?? []).map((args) => args[0] as PastePlan);

describe('PasteRowsDialog', () => {
  it('counts the rows, the errors and the short lines', async () => {
    await open('name\tscore\nAda\t1\nGrace\tlots\nLinus\n');
    expect(text('edits.pasteRows.title')).toBe('Paste 3 rows into people');
    expect(text('edits.pasteRows.add')).toBe('Add 2 rows');
    expect(text('edits.pasteRows.errors')).toContain('1 rows with errors are skipped:');
    expect(text('edits.pasteRows.errors')).toContain('Line 3, score: invalidNumber');
    expect(text('edits.pasteRows.short')).toBe('1 rows are short');
    expect(byTestId('edits.pasteRows.preview')?.querySelectorAll('tbody tr')).toHaveLength(3);
    expect(byTestId('edits.pasteRows.preview')?.textContent).toContain("Doesn't parse");
    // The preview scrolls: the keyboard can reach it (axe scrollable-region-focusable).
    expect(byTestId('edits.pasteRows.preview')?.getAttribute('tabindex')).toBe('0');
    expect(byTestId('edits.pasteRows.preview')?.getAttribute('aria-label')).toBe('Preview');
  });

  it('re-plans when the header checkbox is unticked', async () => {
    await open('name\tscore\nAda\t1\n');
    expect(text('edits.pasteRows.add')).toBe('Add 1 rows');
    byTestId('edits.pasteRows.header')?.click();
    await settle();
    // "score" doesn't parse as a number now that the first line is data.
    expect(text('edits.pasteRows.title')).toBe('Paste 2 rows into people');
    expect(text('edits.pasteRows.add')).toBe('Add 1 rows');
    expect(text('edits.pasteRows.errors')).toContain('Line 1, score: invalidNumber');
  });

  it('remaps a column from its select and notes a column the database fills', async () => {
    await open('7\tAda\t1\n');
    const first = byTestId('edits.pasteRows.map.0') as HTMLSelectElement;
    expect(first.value).toBe('');
    expect(text('edits.pasteRows.fills.0')).toBe('The database usually fills id in');
    const score = byTestId('edits.pasteRows.map.2') as HTMLSelectElement;
    score.value = '';
    score.dispatchEvent(new Event('change', { bubbles: true }));
    await settle();
    expect(byTestId('edits.pasteRows.preview')?.querySelectorAll('thead th')).toHaveLength(1);
  });

  it('offers only columns an insert can set', async () => {
    const wrapper = mount(PasteRowsDialog, {
      props: {
        open: true,
        text: 'Ada\t1\n',
        visible: [
          ...VISIBLE,
          { key: 'total', name: 'total', kind: 'number', nullable: true, editable: false },
        ],
        table: 'people',
        labels: LABELS,
      },
      attachTo: document.body,
    });
    wrappers.push(wrapper);
    await settle();
    const options = [...(byTestId('edits.pasteRows.map.0') as HTMLSelectElement).options].map((o) => o.value);
    expect(options).toEqual(['', 'id', 'name', 'score']);
  });

  it('accepts with Enter and emits the plan; Cancel emits cancel', async () => {
    const wrapper = await open('name\nAda\nGrace\n');
    byTestId('edits.pasteRows.map.0')?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
    );
    await settle();
    const [plan] = added(wrapper);
    expect(plan?.status === 'ready' && plan.rows).toHaveLength(2);
    byTestId('edits.pasteRows.cancel')?.click();
    await settle();
    expect(wrapper.emitted('cancel')).toHaveLength(1);
  });

  it('refuses more than 10,000 rows and has nothing to add', async () => {
    const wrapper = await open(Array.from({ length: 10_001 }, (_, i) => `n${i}`).join('\n'));
    expect(text('edits.pasteRows.tooMany')).toBe('10,001 rows is too many');
    expect(byTestId('edits.pasteRows.add')).toBeNull();
    byTestId('edits.pasteRows')?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
    );
    expect(added(wrapper)).toEqual([]);
  });

  it('says when there is nothing to paste', async () => {
    await open('');
    expect(text('edits.pasteRows.empty')).toBe('Nothing to paste');
  });
});
