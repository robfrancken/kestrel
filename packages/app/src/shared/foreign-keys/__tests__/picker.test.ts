import { suiteError } from '@suite/contracts';
import { mount, type VueWrapper } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';

import type { ForeignKeyLookup, ForeignKeyOption } from '../../../shell/types';
import ForeignKeyPicker from '../ForeignKeyPicker.vue';
import type { ForeignKeyPickerLabels } from '../labels';

// The picker (database 1.x §3.1, review focus 2): one search per burst of typing, the previous one aborted; the
// keyboard picks, hands typed text back, moves and cancels; database text stays text.

const LABELS: ForeignKeyPickerLabels = {
  name: 'Rows of {table}',
  search: 'Search {table}',
  nullItem: 'NULL',
  noRows: 'No matching rows',
  loading: 'Searching…',
  footer: '{table} · shown by {column}',
  footerKeysOnly: '{table} · keys only',
  shownBy: 'Shown by',
  keysOnly: 'Keys only',
  slow: 'Searching {table} is slow: type a key instead',
  failed: "Couldn't search {table}",
};

const ADA: ForeignKeyOption = { values: { customer_id: 42 }, label: 'Ada Lovelace' };
const ADAM: ForeignKeyOption = { values: { customer_id: 97 }, label: 'Adam Smith' };

function fakeLookup(
  answer: (text: string) => Promise<ForeignKeyOption[]> = () => Promise.resolve([ADA, ADAM]),
) {
  const searches: { text: string; signal: AbortSignal }[] = [];
  let display: string | null = 'full_name';
  const setDisplayColumn = vi.fn((name: string | null) => {
    display = name;
  });
  const lookup: ForeignKeyLookup = {
    target: { connectionId: 'c1', database: 'shop', schema: 'public', name: 'customers', kind: 'table' },
    columns: ['customer_id'],
    displayColumns: ['full_name', 'email'],
    displayColumn: () => display,
    setDisplayColumn,
    search: vi.fn((text: string, signal: AbortSignal) => {
      searches.push({ text, signal });
      return answer(text);
    }),
  };
  return { lookup, searches, setDisplayColumn };
}

const wrappers: VueWrapper[] = [];
beforeEach(() => {
  // Date stays real: Vue skips a listener attached at the same Date.now() as the event it would handle.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});
afterEach(() => {
  while (wrappers.length) wrappers.pop()?.unmount();
  vi.useRealTimers();
});

const settle = async (ms = 0) => {
  await vi.advanceTimersByTimeAsync(ms);
  for (let i = 0; i < 5; i++) await nextTick();
  await vi.advanceTimersByTimeAsync(0);
};

async function open(lookup: ForeignKeyLookup, props: Record<string, unknown> = {}) {
  const wrapper = mount(ForeignKeyPicker, {
    props: { lookup, initialText: '', allowNull: false, labels: LABELS, variant: 'cell', ...props },
    attachTo: document.body,
  });
  wrappers.push(wrapper);
  await settle();
  return wrapper;
}

const byTestId = (id: string) => document.body.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const input = () => byTestId('foreignKeys.picker.input') as HTMLInputElement;

async function type(value: string, ms = 0) {
  input().value = value;
  input().dispatchEvent(new Event('input', { bubbles: true }));
  await settle(ms);
}

async function press(key: string, init: KeyboardEventInit = {}) {
  input().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));
  await settle();
}

describe('ForeignKeyPicker', () => {
  it('starts from the initial text, focused, and searches it at once', async () => {
    const { lookup, searches } = fakeLookup();
    await open(lookup, { initialText: '4' });
    expect(input().value).toBe('4');
    expect(document.activeElement).toBe(input());
    expect(searches.map((s) => s.text)).toEqual(['4']);
    expect(byTestId('foreignKeys.picker.option.0')?.textContent).toContain('Ada Lovelace');
    expect(byTestId('foreignKeys.picker.footer')?.textContent).toContain('customers · shown by full_name');
  });

  it('searches once per burst of typing, 150 ms after the last key, aborting the search before', async () => {
    const { lookup, searches } = fakeLookup(() => new Promise(() => undefined));
    await open(lookup);
    await type('a', 50);
    await type('ad', 50);
    await type('ada', 100);
    expect(searches.map((s) => s.text)).toEqual(['']);
    expect(byTestId('foreignKeys.picker.loading')).not.toBeNull();
    await settle(50);
    expect(searches.map((s) => s.text)).toEqual(['', 'ada']);
    expect(searches[0]!.signal.aborted).toBe(true);
    expect(searches[1]!.signal.aborted).toBe(false);
  });

  it('arrows and Enter pick the highlighted row', async () => {
    const { lookup } = fakeLookup();
    const wrapper = await open(lookup);
    await press('ArrowDown');
    await press('Enter');
    expect(wrapper.emitted('pick')).toEqual([[ADAM, 'none']]);
  });

  it('Enter picks the first row once results are in, and hands the text back before', async () => {
    let release: (rows: ForeignKeyOption[]) => void = () => undefined;
    const { lookup } = fakeLookup((text) =>
      text === '' ? Promise.resolve([ADA]) : new Promise((resolve) => (release = resolve)),
    );
    const wrapper = await open(lookup);
    await press('Enter');
    expect(wrapper.emitted('pick')).toEqual([[ADA, 'none']]);
    await type('97', 150);
    await press('Enter');
    expect(wrapper.emitted('text')).toEqual([['97', 'none']]);
    release([ADAM]);
    await settle();
    await press('Enter');
    expect(wrapper.emitted('pick')?.[1]).toEqual([ADAM, 'none']);
  });

  it('Tab and Shift+Tab pick and move; with nothing highlighted they hand the text back', async () => {
    const { lookup } = fakeLookup();
    const wrapper = await open(lookup);
    await press('Tab');
    await press('Tab', { shiftKey: true });
    expect(wrapper.emitted('pick')).toEqual([
      [ADA, 'next'],
      [ADA, 'previous'],
    ]);
    await type('x');
    await press('Tab');
    expect(wrapper.emitted('text')).toEqual([['x', 'next']]);
  });

  it('Escape cancels', async () => {
    const { lookup } = fakeLookup();
    const wrapper = await open(lookup);
    await press('Escape');
    expect(wrapper.emitted('cancel')).toHaveLength(1);
    expect(wrapper.emitted('pick')).toBeUndefined();
  });

  it('keys during IME composition belong to the IME', async () => {
    const { lookup } = fakeLookup();
    const wrapper = await open(lookup);
    await press('Enter', { isComposing: true });
    await press('Escape', { isComposing: true });
    expect(wrapper.emitted('pick')).toBeUndefined();
    expect(wrapper.emitted('cancel')).toBeUndefined();
  });

  it('offers NULL only when the key allows it, and never picks it by default', async () => {
    const without = await open(fakeLookup().lookup);
    expect(byTestId('foreignKeys.picker.null')).toBeNull();
    without.unmount();

    const { lookup } = fakeLookup((text) => Promise.resolve(text === '' ? [ADA] : []));
    const wrapper = await open(lookup, { allowNull: true });
    expect(byTestId('foreignKeys.picker.null')?.textContent).toContain('NULL');
    await type('999', 150);
    expect(byTestId('foreignKeys.picker.empty')?.textContent).toContain('No matching rows');
    await press('Enter');
    expect(wrapper.emitted('text')).toEqual([['999', 'none']]);
    await press('ArrowDown');
    await press('Enter');
    expect(wrapper.emitted('pick')).toEqual([[null, 'none']]);
  });

  it('shows a failed search as text inside the list, and typing still works', async () => {
    const { lookup } = fakeLookup((text) =>
      text === ''
        ? Promise.reject(suiteError('QUERY_ERROR', 'permission denied for <b>customers</b>'))
        : Promise.resolve([ADA]),
    );
    const wrapper = await open(lookup);
    const error = byTestId('foreignKeys.picker.error');
    expect(error?.textContent).toContain("Couldn't search customers");
    expect(error?.textContent).toContain('permission denied for <b>customers</b>');
    expect(error?.querySelector('b')).toBeNull();
    await type('42');
    await press('Enter');
    expect(wrapper.emitted('text')).toEqual([['42', 'none']]);
  });

  it('a slow search says to type a key', async () => {
    const { lookup } = fakeLookup(() => Promise.reject(suiteError('TIMEOUT', 'timed out')));
    await open(lookup);
    expect(byTestId('foreignKeys.picker.error')?.textContent).toContain(
      'Searching customers is slow: type a key instead',
    );
  });

  it('cuts a long label at 200 characters, with the full text as the title', async () => {
    const long = 'x'.repeat(300);
    const { lookup } = fakeLookup(() => Promise.resolve([{ values: { customer_id: 1 }, label: long }]));
    await open(lookup);
    const option = byTestId('foreignKeys.picker.option.0')!;
    expect(option.textContent).toContain(`${'x'.repeat(200)}…`);
    expect(option.textContent).not.toContain('x'.repeat(201));
    expect(option.getAttribute('title')).toBe(long);
  });

  it('shows the owner’s validation message', async () => {
    const { lookup } = fakeLookup();
    await open(lookup, { error: 'Enter a number' });
    expect(byTestId('foreignKeys.picker.invalid')?.textContent).toContain('Enter a number');
    expect(input().getAttribute('aria-invalid')).toBe('true');
  });

  it('Shown by picks another column and searches again', async () => {
    const { lookup, searches, setDisplayColumn } = fakeLookup();
    await open(lookup, { variant: 'popover' });
    const trigger = byTestId('foreignKeys.picker.shownBy')!;
    // Keyboard-reachable in a popover: Tab gets there, ArrowDown opens the menu.
    expect(trigger.tabIndex).toBe(0);
    trigger.focus();
    trigger.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }),
    );
    await settle();
    const email = byTestId('foreignKeys.picker.shownBy.email');
    expect(email).not.toBeNull();
    email!.click();
    await settle();
    expect(setDisplayColumn).toHaveBeenCalledWith('email');
    expect(searches).toHaveLength(2);
    expect(byTestId('foreignKeys.picker.footer')?.textContent).toContain('customers · shown by email');
  });

  it('keeps the listbox to options: messages are live regions outside it, the cell footer a description', async () => {
    const { lookup } = fakeLookup((text) => Promise.resolve(text === '' ? [ADA, ADAM] : []));
    await open(lookup, { allowNull: true });
    const listbox = document.body.querySelector('[role="listbox"]')!;
    const exposed = (root: Element) =>
      [...root.querySelectorAll('*')].filter(
        (el) =>
          !el.closest('[aria-hidden="true"]') && el.matches('[role]:not([role="option"]), button, a, input'),
      );
    expect(exposed(listbox)).toEqual([]);
    const description = document.getElementById(input().getAttribute('aria-describedby') ?? '');
    expect(description?.textContent).toContain('customers · shown by full_name');
    await type('zzz', 150);
    expect(byTestId('foreignKeys.picker.status')?.textContent).toContain('No matching rows');
    expect(exposed(listbox)).toEqual([]);
  });

  it('a cell picker hands the text back when focus leaves it', async () => {
    const { lookup } = fakeLookup();
    const wrapper = await open(lookup, { initialText: '42' });
    const outside = document.createElement('button');
    document.body.append(outside);
    outside.focus();
    await settle();
    expect(wrapper.emitted('text')).toEqual([['42', 'blur']]);
    outside.remove();
  });
});
