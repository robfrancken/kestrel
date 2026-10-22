import { describe, expect, it } from 'vitest';

import { fromCellValue, toParamValue, type ParamDraft } from '../values';

// A parameter's typed value (WP 5.13, plan §2.4): what the values dialog sends for each type.

const draft = (text: string, type: ParamDraft['type'] = 'auto', isNull = false): ParamDraft => ({
  text,
  type,
  isNull,
});

describe('toParamValue', () => {
  it('NULL wins over the text', () => {
    expect(toParamValue(draft('42', 'number', true))).toEqual({ value: null });
  });

  it('text is sent as typed', () => {
    expect(toParamValue(draft('01234', 'text'))).toEqual({ value: '01234' });
    expect(toParamValue(draft('', 'text'))).toEqual({ value: '' });
  });

  it('numbers stay exact: big integers as bigint, decimals that a double would change as decimal', () => {
    expect(toParamValue(draft('42', 'number'))).toEqual({ value: 42 });
    expect(toParamValue(draft('-1.5', 'number'))).toEqual({ value: -1.5 });
    expect(toParamValue(draft('9007199254740993', 'number'))).toEqual({
      value: { $t: 'bigint', v: '9007199254740993' },
    });
    expect(toParamValue(draft('1.10', 'number'))).toEqual({ value: { $t: 'decimal', v: '1.10' } });
    expect(toParamValue(draft('1e3', 'number'))).toEqual({ value: { $t: 'decimal', v: '1e3' } });
    for (const bad of ['', 'abc', '1,5', '0x10', '1.2.3'])
      expect(toParamValue(draft(bad, 'number'))).toEqual({ error: 'number' });
  });

  it('booleans take true, false, 1 and 0 in any case', () => {
    expect(toParamValue(draft('TRUE', 'boolean'))).toEqual({ value: true });
    expect(toParamValue(draft('0', 'boolean'))).toEqual({ value: false });
    expect(toParamValue(draft('yes', 'boolean'))).toEqual({ error: 'boolean' });
  });

  it('JSON must parse, and is sent as its text', () => {
    expect(toParamValue(draft('{"a": 1}', 'json'))).toEqual({ value: { $t: 'json', v: '{"a": 1}' } });
    expect(toParamValue(draft('{', 'json'))).toEqual({ error: 'json' });
  });

  it('auto sends canonical numbers as numbers and everything else as text', () => {
    expect(toParamValue(draft('42'))).toEqual({ value: 42 });
    expect(toParamValue(draft('-7'))).toEqual({ value: -7 });
    expect(toParamValue(draft('2.5'))).toEqual({ value: 2.5 });
    expect(toParamValue(draft('9007199254740993'))).toEqual({
      value: { $t: 'bigint', v: '9007199254740993' },
    });
    for (const text of ['01234', '1.10', '1e3', 'true', '', ' 42', 'abc'])
      expect(toParamValue(draft(text)), text).toEqual({ value: text });
  });
});

describe('fromCellValue', () => {
  it('turns a recorded value back into a draft that sends the same value', () => {
    const values = [
      null,
      'Ada',
      42,
      true,
      { $t: 'bigint', v: '9007199254740993' },
      { $t: 'decimal', v: '1.10' },
      { $t: 'json', v: '{"a":1}' },
    ] as const;
    for (const value of values)
      expect(toParamValue(fromCellValue(value)), JSON.stringify(value)).toEqual({ value });
  });

  it('keeps other tagged values as their text', () => {
    expect(fromCellValue({ $t: 'date', v: '2026-10-22' })).toEqual(draft('2026-10-22', 'text'));
  });
});
