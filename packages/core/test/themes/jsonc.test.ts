import { describe, expect, it } from 'vitest';

import { parseJsonc } from '../../src/themes/jsonc';

// Theming design §5: VS Code theme files are JSONC, with comments and trailing commas.

describe('parseJsonc', () => {
  it('allows line and block comments and trailing commas', () => {
    const text = '{\n  // a comment\n  "a": [1, 2,],\n  /* block */ "b": { "c": true, },\n}\n';
    expect(parseJsonc(text)).toEqual({ ok: true, value: { a: [1, 2], b: { c: true } } });
  });

  it('ignores a byte order mark', () => {
    expect(parseJsonc('\uFEFF{"a": 1}')).toEqual({ ok: true, value: { a: 1 } });
  });

  it('gives the 1-based line of the first error', () => {
    const read = parseJsonc('{\n  "a": 1,\n  "b": oops\n}');
    expect(read).toMatchObject({ ok: false, line: 3 });
  });

  it('rejects empty text and trailing garbage', () => {
    expect(parseJsonc('')).toMatchObject({ ok: false, line: 1 });
    expect(parseJsonc('{}\n{}')).toMatchObject({ ok: false, line: 2 });
  });

  it('reports nesting too deep to parse as an error instead of throwing', () => {
    expect(parseJsonc('['.repeat(100_000))).toMatchObject({ ok: false, line: 1 });
    expect(parseJsonc(`{"a":${'{"a":'.repeat(50_000)}`)).toMatchObject({ ok: false });
  });

  it('never quotes the text in its message', () => {
    const read = parseJsonc('{ "token": Hunter2 }');
    expect(read.ok ? '' : read.message).not.toContain('Hunter2');
  });
});
