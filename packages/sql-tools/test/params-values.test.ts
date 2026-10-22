import { describe, expect, it } from 'vitest';

import { findParameters, historyParameters, parametersKey, usedParameters } from '../src/params';

// The values a run's parameters use (WP 5.13, plan §2.5 and §2.7), shared by the core and the mock.

const found = (sql: string) => findParameters(sql, 'postgres');

describe('usedParameters', () => {
  it('keeps the values the text uses, by key, and leaves the rest out', () => {
    expect(usedParameters(found('SELECT :a, $1, :a'), { a: 'x', '1': 2, unused: true })).toEqual({
      a: 'x',
      '1': 2,
    });
    expect(usedParameters([], { a: 1 })).toEqual({});
  });

  it('refuses a key without a value, before anything runs', () => {
    expect(() => usedParameters(found('SELECT :a, :b'), { a: 1 })).toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT', data: { reason: 'missingParameter', key: 'b' } }),
    );
  });

  it('takes NULL as a value', () => {
    expect(usedParameters(found('SELECT :a'), { a: null })).toEqual({ a: null });
  });

  it('refuses a value that can not be bound: a large preview, or a binary cut to its preview', () => {
    for (const value of [
      { $t: 'large', kind: 'text', size: 300_000, preview: 'x' } as const,
      { $t: 'binary', size: 100, hex: '00ff' } as const,
    ])
      expect(() => usedParameters(found('SELECT :a'), { a: value })).toThrow(
        expect.objectContaining({ code: 'INVALID_INPUT', data: { reason: 'unbindableValue', key: 'a' } }),
      );
    const whole = { $t: 'binary', size: 2, hex: '00ff' } as const;
    expect(usedParameters(found('SELECT :a'), { a: whole })).toEqual({ a: whole });
  });
});

describe('historyParameters', () => {
  it('redacts secret-looking keys', () => {
    expect(historyParameters({ id: 7, password: 'hunter2', api_token: 'abc' })).toEqual({
      id: 7,
      password: '[redacted]',
      api_token: '[redacted]',
    });
  });

  it('keeps a long text, json or bytes value as a preview', () => {
    const long = 'x'.repeat(5000);
    expect(historyParameters({ a: long, b: { $t: 'json', v: `"${long}"` } })).toEqual({
      a: { $t: 'large', kind: 'text', size: 5000, preview: 'x'.repeat(200) },
      b: { $t: 'large', kind: 'json', size: 5002, preview: `"${'x'.repeat(199)}` },
    });
    expect(historyParameters({ c: { $t: 'bytes', base64: 'A'.repeat(8000) } })).toEqual({
      c: { $t: 'large', kind: 'binary', size: 6000, preview: '' },
    });
    expect(historyParameters({ d: 'x'.repeat(4096) })).toEqual({ d: 'x'.repeat(4096) });
  });
});

describe('parametersKey', () => {
  it('is empty without values, and the same whatever the key order', () => {
    expect(parametersKey({})).toBe('');
    expect(parametersKey({ a: 1, b: 'x' })).toBe(parametersKey({ b: 'x', a: 1 }));
    expect(parametersKey({ a: 1 })).not.toBe(parametersKey({ a: '1' }));
    expect(parametersKey({ a: 1 })).not.toBe(parametersKey({ a: 2 }));
  });
});
