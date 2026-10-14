import type { ThemeFile } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { parseThemeFile, serializeThemeFile } from '../../src/themes/files';

// Theming design §5: a custom theme file is JSON in the {brand} theme format; a broken one is reported by line.

const midnight: ThemeFile = {
  version: 1,
  name: 'Midnight',
  kind: 'dark',
  extends: 'nord',
  tokens: { primary: '#88c0d0' },
};

describe('parseThemeFile', () => {
  it('reads a theme file', () => {
    expect(parseThemeFile(JSON.stringify(midnight))).toEqual({ ok: true, file: midnight });
  });

  it('keeps keys it does not know, for the validator to report', () => {
    const read = parseThemeFile(JSON.stringify({ ...midnight, $schema: 'x', tokens: { glow: '#fff' } }));
    expect(read).toMatchObject({ ok: true, file: { $schema: 'x', tokens: { glow: '#fff' } } });
  });

  it('ignores a byte order mark', () => {
    expect(parseThemeFile(`\uFEFF${JSON.stringify(midnight)}`)).toEqual({ ok: true, file: midnight });
  });

  it('gives the line of a syntax error without quoting the file', () => {
    const text = '{\n  "version": 1,\n  "name": "Hunter2-secret" oops,\n  "kind": "dark"\n}\n';
    const read = parseThemeFile(text);
    expect(read).toMatchObject({ ok: false, line: 3 });
    expect(read.ok ? '' : read.message).not.toContain('Hunter2');
  });

  it('rejects JSON that is not a theme file, without a line', () => {
    const read = parseThemeFile(JSON.stringify({ version: 1, name: 'No kind' }));
    expect(read).toMatchObject({ ok: false, line: null });
    expect(read.ok ? '' : read.message).toContain('kind');
    expect(parseThemeFile('[]')).toMatchObject({ ok: false, line: null });
    expect(parseThemeFile(JSON.stringify({ ...midnight, version: 2 }))).toMatchObject({ ok: false });
  });
});

describe('parseThemeFile on hostile text', () => {
  it('reports nesting too deep to scan as a syntax error instead of throwing', () => {
    const read = parseThemeFile('['.repeat(100_000));
    expect(read).toMatchObject({ ok: false });
  });
});

describe('serializeThemeFile', () => {
  it('writes indented JSON with a final newline that reads back the same', () => {
    const text = serializeThemeFile(midnight);
    expect(text).toBe(`${JSON.stringify(midnight, null, 2)}\n`);
    expect(parseThemeFile(text)).toEqual({ ok: true, file: midnight });
  });
});
