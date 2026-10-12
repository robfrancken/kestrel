import type { CellKind } from '@suite/contracts';
import { describe, expect, it, vi } from 'vitest';

import { editText, editorKind, isEditableValue, validate, type EditColumn } from '../editing/validate';

// WP 1.9 item 6: typed text becomes an EditValue for the column's kind, or an error that blocks the commit.
// Exact kinds (bigint, decimal, JSON) stay text: nothing goes through Number or JSON re-serialization.

const col = (kind: CellKind, extra: Partial<EditColumn> = {}): EditColumn => ({
  kind,
  typeName: kind,
  nullable: true,
  ...extra,
});

describe('validate', () => {
  it('keeps text as typed, with the empty string distinct from NULL', () => {
    expect(validate(col('text'), '  hello ')).toEqual({ ok: true, value: '  hello ' });
    expect(validate(col('text'), '')).toEqual({ ok: true, value: '' });
  });

  it('parses numbers: integers, floats and exponents', () => {
    expect(validate(col('number'), '42')).toEqual({ ok: true, value: 42 });
    expect(validate(col('number'), ' -3.5 ')).toEqual({ ok: true, value: -3.5 });
    expect(validate(col('number'), '1e3')).toEqual({ ok: true, value: 1000 });
    expect(validate(col('number'), '.5')).toEqual({ ok: true, value: 0.5 });
    for (const bad of ['abc', '1,000', '1e', '--1', 'Infinity', 'NaN', '1e999'])
      expect(validate(col('number'), bad)).toEqual({ ok: false, error: 'number' });
  });

  it('keeps an integer beyond the safe range exact as a bigint', () => {
    expect(validate(col('number'), '9007199254740993')).toEqual({
      ok: true,
      value: { $t: 'bigint', v: '9007199254740993' },
    });
  });

  it('keeps bigint and decimal as exact text, never through Number', () => {
    const toNumber = vi.spyOn(globalThis, 'Number');
    expect(validate(col('bigint'), '123456789012345678901234567890')).toEqual({
      ok: true,
      value: { $t: 'bigint', v: '123456789012345678901234567890' },
    });
    // Inside ±(2^53 − 1) a bigint is a plain number, as the core sends it (02 §2.5); checked by digits, not Number.
    expect(validate(col('bigint'), '+0042')).toEqual({ ok: true, value: 42 });
    expect(validate(col('bigint'), '-0')).toEqual({ ok: true, value: 0 });
    expect(validate(col('bigint'), '-9007199254740991')).toEqual({ ok: true, value: -9007199254740991 });
    expect(validate(col('bigint'), '9007199254740992')).toEqual({
      ok: true,
      value: { $t: 'bigint', v: '9007199254740992' },
    });
    expect(validate(col('decimal'), '12345678901234567890.123456789')).toEqual({
      ok: true,
      value: { $t: 'decimal', v: '12345678901234567890.123456789' },
    });
    expect(validate(col('decimal'), '-1.50')).toEqual({ ok: true, value: { $t: 'decimal', v: '-1.50' } });
    expect(toNumber).not.toHaveBeenCalled();
    toNumber.mockRestore();
    expect(validate(col('bigint'), '1.5')).toEqual({ ok: false, error: 'integer' });
    expect(validate(col('decimal'), '1.2.3')).toEqual({ ok: false, error: 'decimal' });
  });

  it('parses booleans', () => {
    for (const yes of ['true', 'TRUE', 't', '1', 'yes'])
      expect(validate(col('boolean'), yes)).toEqual({ ok: true, value: true });
    for (const no of ['false', 'f', '0', 'No'])
      expect(validate(col('boolean'), no)).toEqual({ ok: true, value: false });
    expect(validate(col('boolean'), 'maybe')).toEqual({ ok: false, error: 'boolean' });
  });

  it('accepts only the column enum values', () => {
    const status = col('enum', { enumValues: ['paid', 'shipped'] });
    expect(validate(status, 'paid')).toEqual({ ok: true, value: 'paid' });
    expect(validate(status, 'Paid')).toEqual({ ok: false, error: 'enum' });
    expect(validate(col('enum', { enumValues: null }), 'anything')).toEqual({ ok: true, value: 'anything' });
  });

  it('validates dates, times and timestamps per kind', () => {
    expect(validate(col('date'), '2026-02-28')).toEqual({ ok: true, value: { $t: 'date', v: '2026-02-28' } });
    expect(validate(col('date'), '2024-02-29')).toEqual({ ok: true, value: { $t: 'date', v: '2024-02-29' } });
    for (const bad of ['2026-02-29', '2026-13-01', '26-01-01', '2026-01-01 10:00'])
      expect(validate(col('date'), bad)).toEqual({ ok: false, error: 'date' });

    for (const good of ['13:45', '13:45:00', '13:45:00.123456', '13:45:00+02', '24:00:00', '08:00:00Z'])
      expect(validate(col('time'), good)).toEqual({ ok: true, value: { $t: 'time', v: good } });
    for (const bad of ['25:00', '12:60', '1:2', '12:00:00.1234567'])
      expect(validate(col('time'), bad)).toEqual({ ok: false, error: 'time' });

    expect(validate(col('timestamp', { typeName: 'timestamptz' }), '2026-09-30 13:45:00+02')).toEqual({
      ok: true,
      value: { $t: 'timestamp', v: '2026-09-30 13:45:00+02', tz: true },
    });
    expect(validate(col('timestamp', { typeName: 'timestamp' }), '2026-09-30T13:45:00.5')).toEqual({
      ok: true,
      value: { $t: 'timestamp', v: '2026-09-30T13:45:00.5', tz: false },
    });
    expect(validate(col('timestamp', { typeName: 'timestamp without time zone' }), '2026-09-30')).toEqual({
      ok: true,
      value: { $t: 'timestamp', v: '2026-09-30', tz: false },
    });
    expect(validate(col('timestamp', { typeName: 'timestamp with time zone' }), '2026-09-30')).toEqual({
      ok: true,
      value: { $t: 'timestamp', v: '2026-09-30', tz: true },
    });
    // The current value knows best.
    expect(
      validate(col('timestamp', { typeName: 'DATETIME' }), '2026-09-30', {
        $t: 'timestamp',
        v: 'x',
        tz: true,
      }),
    ).toEqual({ ok: true, value: { $t: 'timestamp', v: '2026-09-30', tz: true } });
    expect(validate(col('timestamp', { typeName: 'DATETIME' }), '2026-09-30')).toEqual({
      ok: true,
      value: { $t: 'timestamp', v: '2026-09-30', tz: false },
    });
    expect(validate(col('timestamp'), '2026-09-31 10:00')).toEqual({ ok: false, error: 'timestamp' });
  });

  it('validates JSON and keeps its raw text', () => {
    expect(validate(col('json'), '{"n": 12345678901234567890}')).toEqual({
      ok: true,
      value: { $t: 'json', v: '{"n": 12345678901234567890}' },
    });
    expect(validate(col('json'), '{bad')).toEqual({ ok: false, error: 'json' });
  });

  it('tags intervals and other types as text', () => {
    expect(validate(col('interval'), '1 day')).toEqual({ ok: true, value: { $t: 'interval', v: '1 day' } });
    expect(validate(col('other', { typeName: 'point' }), '(1,2)')).toEqual({
      ok: true,
      value: { $t: 'other', v: '(1,2)', typeName: 'point' },
    });
    expect(validate(col('uuid'), 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11')).toEqual({
      ok: true,
      value: 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11',
    });
  });

  it('empty input outside text is NULL for a nullable column and an error otherwise', () => {
    expect(validate(col('number'), '  ')).toEqual({ ok: true, value: null });
    expect(validate(col('date', { nullable: null }), '')).toEqual({ ok: true, value: null });
    expect(validate(col('number', { nullable: false }), '')).toEqual({ ok: false, error: 'required' });
  });
});

describe('editText', () => {
  it('is the text an editor starts from', () => {
    expect(editText(null)).toBe('');
    expect(editText(undefined)).toBe('');
    expect(editText('a')).toBe('a');
    expect(editText(1.5)).toBe('1.5');
    expect(editText(false)).toBe('false');
    expect(editText({ $t: 'bigint', v: '99999999999999999999' })).toBe('99999999999999999999');
    expect(editText({ $t: 'json', v: '{"a": 1}' })).toBe('{"a": 1}');
    expect(editText({ $t: 'timestamp', v: '2026-01-01 00:00', tz: false })).toBe('2026-01-01 00:00');
  });
});

describe('editorKind and isEditableValue', () => {
  it('picks an editor by kind, and the popover for JSON and long text', () => {
    expect(editorKind(col('text'), 'short')).toBe('text');
    expect(editorKind(col('text'), 'two\nlines')).toBe('popover');
    expect(editorKind(col('text'), 'x'.repeat(200))).toBe('popover');
    expect(editorKind(col('json'), null)).toBe('popover');
    expect(editorKind(col('number'), 1)).toBe('number');
    expect(editorKind(col('bigint'), null)).toBe('number');
    expect(editorKind(col('decimal'), null)).toBe('number');
    expect(editorKind(col('boolean'), true)).toBe('boolean');
    expect(editorKind(col('enum', { enumValues: ['a'] }), 'a')).toBe('enum');
    expect(editorKind(col('enum', { enumValues: null }), 'a')).toBe('text');
    expect(editorKind(col('date'), null)).toBe('datetime');
    expect(editorKind(col('time'), null)).toBe('datetime');
    expect(editorKind(col('timestamp'), null)).toBe('datetime');
    expect(editorKind(col('interval'), null)).toBe('text');
    expect(editorKind(col('binary'), null)).toBeNull();
    expect(editorKind(col('array'), null)).toBeNull();
  });

  it('never edits large, binary or array values in the cell', () => {
    expect(isEditableValue({ $t: 'large', kind: 'text', size: 300_000, preview: 'x' })).toBe(false);
    expect(isEditableValue({ $t: 'bytes', base64: 'AA==' })).toBe(false);
    expect(isEditableValue({ $t: 'binary', size: 1, hex: '00' })).toBe(false);
    expect(isEditableValue({ $t: 'array', v: [] })).toBe(false);
    expect(isEditableValue(null)).toBe(true);
    expect(isEditableValue('x')).toBe(true);
  });
});
