import type { CellKind, CellValue } from '@suite/contracts';
import { mount, type VueWrapper } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { nextTick, type Component } from 'vue';

import BooleanEditor from '../editing/editors/BooleanEditor.vue';
import DateTimeEditor from '../editing/editors/DateTimeEditor.vue';
import EnumEditor from '../editing/editors/EnumEditor.vue';
import NumberEditor from '../editing/editors/NumberEditor.vue';
import TextEditor from '../editing/editors/TextEditor.vue';
import { DEFAULT_LABELS } from '../labels';
import type { GridColumn } from '../types';

// WP 1.9 item 6, acceptance criterion 5: each in-cell editor starts from the current (or staged) value, validates
// as the user types, commits once with Enter or Tab and cancels with Escape.

const column = (kind: CellKind, extra: Partial<GridColumn> = {}): GridColumn => ({
  key: 'c',
  name: 'c',
  typeName: kind,
  kind,
  nullable: true,
  ...extra,
});

const wrappers: { unmount(): void }[] = [];
afterEach(() => {
  while (wrappers.length) wrappers.pop()?.unmount();
});

async function open(
  editor: Component,
  col: GridColumn,
  value: CellValue | undefined,
  initialText?: string,
): Promise<VueWrapper> {
  const wrapper = mount(editor, {
    props: {
      column: col,
      value,
      labels: DEFAULT_LABELS,
      ...(initialText === undefined ? {} : { initialText }),
    },
    attachTo: document.body,
  });
  wrappers.push(wrapper);
  await nextTick();
  return wrapper;
}

const field = (wrapper: VueWrapper) => wrapper.get('[data-testid="grid.editor.input"]');
const key = (wrapper: VueWrapper, name: string, init: KeyboardEventInit = {}) =>
  field(wrapper).trigger('keydown', { key: name, ...init });
const commits = (wrapper: VueWrapper) => wrapper.emitted('commit') ?? [];

describe('TextEditor', () => {
  it('starts from the current value, focused, and commits the typed text with Enter', async () => {
    const wrapper = await open(TextEditor, column('text'), 'hello');
    const input = field(wrapper).element as HTMLInputElement;
    expect(input.value).toBe('hello');
    expect(document.activeElement).toBe(input);
    await field(wrapper).setValue('world');
    await key(wrapper, 'Enter');
    expect(commits(wrapper)).toEqual([['world', 'none']]);
  });

  it('starts from a typed character instead of the value', async () => {
    const wrapper = await open(TextEditor, column('text'), 'hello', 'x');
    expect((field(wrapper).element as HTMLInputElement).value).toBe('x');
  });

  it('Tab and Shift+Tab commit and move', async () => {
    const wrapper = await open(TextEditor, column('text'), 'a');
    await key(wrapper, 'Tab');
    expect(commits(wrapper)).toEqual([['a', 'next']]);
    const back = await open(TextEditor, column('text'), 'a');
    await key(back, 'Tab', { shiftKey: true });
    expect(commits(back)).toEqual([['a', 'previous']]);
  });

  it('Escape cancels and emits no commit', async () => {
    const wrapper = await open(TextEditor, column('text'), 'a');
    await field(wrapper).setValue('b');
    await key(wrapper, 'Escape');
    expect(wrapper.emitted('cancel')).toHaveLength(1);
    expect(commits(wrapper)).toEqual([]);
  });

  it('emits exactly once: a blur after Enter commits nothing more', async () => {
    const wrapper = await open(TextEditor, column('text'), 'a');
    await key(wrapper, 'Enter');
    await field(wrapper).trigger('blur');
    await key(wrapper, 'Enter');
    expect(commits(wrapper)).toHaveLength(1);
  });

  it('a blur commits a valid value, without taking focus back', async () => {
    const wrapper = await open(TextEditor, column('text'), 'a');
    await field(wrapper).setValue('b');
    await field(wrapper).trigger('blur');
    expect(commits(wrapper)).toEqual([['b', 'blur']]);
  });

  it('a blur while the window is in the background keeps the edit open', async () => {
    const wrapper = await open(DateTimeEditor, column('date'), null);
    await field(wrapper).setValue('2026-1');
    const hasFocus = vi.spyOn(document, 'hasFocus').mockReturnValue(false);
    await field(wrapper).trigger('blur');
    hasFocus.mockRestore();
    expect(commits(wrapper)).toEqual([]);
    expect(wrapper.emitted('cancel')).toBeUndefined();
  });

  it('Enter or Escape while an IME is composing belong to the IME', async () => {
    const wrapper = await open(TextEditor, column('text'), 'a');
    await key(wrapper, 'Enter', { isComposing: true });
    await key(wrapper, 'Escape', { isComposing: true });
    expect(commits(wrapper)).toEqual([]);
    expect(wrapper.emitted('cancel')).toBeUndefined();
  });
});

describe('an untouched editor commits the value it started from', () => {
  // Opening a NULL cell and pressing Enter must not turn NULL into '', false or the first enum value.
  it('text', async () => {
    const wrapper = await open(TextEditor, column('text'), null);
    await key(wrapper, 'Enter');
    expect(commits(wrapper)).toEqual([[null, 'none']]);
  });

  it('boolean', async () => {
    const wrapper = await open(BooleanEditor, column('boolean'), null);
    await key(wrapper, 'Tab');
    expect(commits(wrapper)).toEqual([[null, 'next']]);
  });

  it('enum, on blur', async () => {
    const wrapper = await open(EnumEditor, column('enum', { enumValues: ['a', 'b'] }), null);
    await field(wrapper).trigger('blur');
    expect(commits(wrapper)).toEqual([[null, 'blur']]);
  });

  it('a value the validator would reject, unchanged', async () => {
    const wrapper = await open(DateTimeEditor, column('timestamp'), {
      $t: 'timestamp',
      v: 'infinity',
      tz: false,
    });
    await key(wrapper, 'Enter');
    expect(commits(wrapper)).toEqual([[{ $t: 'timestamp', v: 'infinity', tz: false }, 'none']]);
  });

  it('but a started-by-typing edit is a change', async () => {
    const wrapper = await open(TextEditor, column('text'), null, 'q');
    await key(wrapper, 'Enter');
    expect(commits(wrapper)).toEqual([['q', 'none']]);
  });
});

describe('NumberEditor', () => {
  it('validates as the user types and blocks the commit while invalid', async () => {
    const wrapper = await open(NumberEditor, column('number'), 1);
    await field(wrapper).setValue('12x');
    expect(field(wrapper).attributes('aria-invalid')).toBe('true');
    expect(wrapper.get('[data-testid="grid.editor.error"]').text()).toBe(DEFAULT_LABELS.invalidNumber);
    await key(wrapper, 'Enter');
    await key(wrapper, 'Tab');
    expect(commits(wrapper)).toEqual([]);
    await field(wrapper).setValue('12.5');
    expect(wrapper.find('[data-testid="grid.editor.error"]').exists()).toBe(false);
    await key(wrapper, 'Enter');
    expect(commits(wrapper)).toEqual([[12.5, 'none']]);
  });

  it('a blur while invalid cancels', async () => {
    const wrapper = await open(NumberEditor, column('number'), 1);
    await field(wrapper).setValue('nope');
    await field(wrapper).trigger('blur');
    expect(commits(wrapper)).toEqual([]);
    expect(wrapper.emitted('cancel')).toHaveLength(1);
  });

  it('keeps bigint and decimal values exact', async () => {
    const big = await open(NumberEditor, column('bigint'), { $t: 'bigint', v: '9223372036854775807' });
    expect((field(big).element as HTMLInputElement).value).toBe('9223372036854775807');
    await field(big).setValue('9223372036854775806');
    await key(big, 'Enter');
    expect(commits(big)).toEqual([[{ $t: 'bigint', v: '9223372036854775806' }, 'none']]);

    const dec = await open(NumberEditor, column('decimal'), { $t: 'decimal', v: '0.10' });
    await field(dec).setValue('0.1000000000000000000001');
    await key(dec, 'Enter');
    expect(commits(dec)).toEqual([[{ $t: 'decimal', v: '0.1000000000000000000001' }, 'none']]);
  });

  it('is right-aligned', async () => {
    const wrapper = await open(NumberEditor, column('number'), 1);
    expect(field(wrapper).classes()).toContain('text-right');
  });
});

describe('DateTimeEditor', () => {
  it('validates per kind', async () => {
    const date = await open(DateTimeEditor, column('date'), { $t: 'date', v: '2026-01-01' });
    await field(date).setValue('2026-02-30');
    expect(date.get('[data-testid="grid.editor.error"]').text()).toBe(DEFAULT_LABELS.invalidDate);
    await field(date).setValue('2026-02-28');
    await key(date, 'Enter');
    expect(commits(date)).toEqual([[{ $t: 'date', v: '2026-02-28' }, 'none']]);

    const time = await open(DateTimeEditor, column('time'), null);
    await field(time).setValue('13:45:00');
    await key(time, 'Enter');
    expect(commits(time)).toEqual([[{ $t: 'time', v: '13:45:00' }, 'none']]);

    const stamp = await open(DateTimeEditor, column('timestamp', { typeName: 'timestamptz' }), null);
    await field(stamp).setValue('2026-09-30 13:45:00+02');
    await key(stamp, 'Enter');
    expect(commits(stamp)).toEqual([[{ $t: 'timestamp', v: '2026-09-30 13:45:00+02', tz: true }, 'none']]);
  });
});

describe('BooleanEditor', () => {
  it('toggles with Space and commits with Enter', async () => {
    const wrapper = await open(BooleanEditor, column('boolean'), false);
    expect(field(wrapper).attributes('aria-checked')).toBe('false');
    await field(wrapper).trigger('click');
    expect(field(wrapper).attributes('aria-checked')).toBe('true');
    await key(wrapper, 'Enter');
    expect(commits(wrapper)).toEqual([[true, 'none']]);
  });

  it('starts from a typed t or f', async () => {
    const wrapper = await open(BooleanEditor, column('boolean'), false, 't');
    await key(wrapper, 'Tab');
    expect(commits(wrapper)).toEqual([[true, 'next']]);
  });

  it('Escape cancels', async () => {
    const wrapper = await open(BooleanEditor, column('boolean'), true);
    await key(wrapper, 'Escape');
    expect(wrapper.emitted('cancel')).toHaveLength(1);
    expect(commits(wrapper)).toEqual([]);
  });
});

describe('EnumEditor', () => {
  const status = column('enum', { enumValues: ['pending', 'paid', 'shipped'] });

  it('offers only the enum values and commits the chosen one', async () => {
    const wrapper = await open(EnumEditor, status, 'paid');
    const options = wrapper.findAll('option').map((option) => option.text());
    expect(options).toEqual(['pending', 'paid', 'shipped']);
    expect((field(wrapper).element as HTMLSelectElement).value).toBe('paid');
    await field(wrapper).setValue('shipped');
    await key(wrapper, 'Enter');
    expect(commits(wrapper)).toEqual([['shipped', 'none']]);
  });

  it('starts on the first value matching a typed character', async () => {
    const wrapper = await open(EnumEditor, status, 'pending', 's');
    expect((field(wrapper).element as HTMLSelectElement).value).toBe('shipped');
  });

  it('Escape cancels', async () => {
    const wrapper = await open(EnumEditor, status, 'paid');
    await key(wrapper, 'Escape');
    expect(wrapper.emitted('cancel')).toHaveLength(1);
  });
});
