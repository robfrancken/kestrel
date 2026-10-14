import { readFileSync } from 'node:fs';
import path from 'node:path';

import { ENV_TOKENS, type ThemeFile } from '@suite/contracts';
import { baseFor, BUILTIN_THEMES, validateTheme } from '@suite/ui-kit/themes';
import { describe, expect, it } from 'vitest';

import { parseJsonc } from '../../src/themes/jsonc';
import {
  convertVsCodeTheme,
  isNativeThemeFile,
  mergeVsCodeThemes,
  normalizeVsCodeColor,
  type VsCodeTheme,
} from '../../src/themes/vscode';

// Theming design §5, §10: converting VS Code colour themes, with real MIT themes from microsoft/vscode as fixtures.

const FIXTURES = path.join(import.meta.dirname, 'fixtures');

function fixture(name: string): VsCodeTheme {
  const read = parseJsonc(readFileSync(path.join(FIXTURES, name), 'utf8'));
  if (!read.ok) throw new Error(`${name} does not parse`);
  return read.value as VsCodeTheme;
}

const validate = (file: ThemeFile) => validateTheme({ ...file, id: 'custom:test' }, baseFor(file));

describe('convertVsCodeTheme', () => {
  it('converts Dark+ (with its include merged) to a dark theme on the Dark base', () => {
    const theme = mergeVsCodeThemes(fixture('vscode/dark_vs.json'), fixture('vscode/dark_plus.json'));
    const file = convertVsCodeTheme(theme, 'dark_plus');
    expect(file).toMatchObject({ version: 1, name: 'Dark+', kind: 'dark', extends: 'dark' });
    expect(file.tokens).toMatchObject({ background: '#1e1e1e', foreground: '#d4d4d4' });
    expect(file.editor).toMatchObject({
      keyword: '#569cd6',
      string: '#ce9178',
      comment: '#6a9955',
      number: '#b5cea8',
      function: '#dcdcaa',
      error: '#f44747',
    });
  });

  it('converts Solarized Light to a light theme on the Light base', () => {
    const file = convertVsCodeTheme(fixture('vscode/solarized-light-color-theme.json'), 'solarized');
    expect(file).toMatchObject({ kind: 'light', extends: 'light' });
    expect(file.tokens).toMatchObject({ background: '#fdf6e3', primary: '#ac9d57', ring: '#b49471' });
    expect(file.editor).toMatchObject({ keyword: '#859900', string: '#2aa198', number: '#d33682' });
  });

  it('takes the kind and base from the VS Code type', () => {
    expect(convertVsCodeTheme({ type: 'light' }, 'x')).toMatchObject({ kind: 'light', extends: 'light' });
    expect(convertVsCodeTheme({ type: 'dark' }, 'x')).toMatchObject({ kind: 'dark', extends: 'dark' });
    expect(convertVsCodeTheme({ type: 'hc' }, 'x')).toMatchObject({ kind: 'dark', extends: 'hc-dark' });
    expect(convertVsCodeTheme({ type: 'hcLight' }, 'x')).toMatchObject({
      kind: 'light',
      extends: 'hc-light',
    });
  });

  it('guesses the kind from the editor background when there is no type', () => {
    expect(convertVsCodeTheme({ colors: { 'editor.background': '#fafafa' } }, 'x').kind).toBe('light');
    expect(convertVsCodeTheme({ colors: { 'editor.background': '#202020' } }, 'x').kind).toBe('dark');
    expect(convertVsCodeTheme({}, 'x').kind).toBe('dark');
  });

  it('names the theme after the file when it has no name of its own', () => {
    expect(convertVsCodeTheme({}, 'my-theme').name).toBe('my-theme');
    expect(convertVsCodeTheme({ name: '   ' }, 'my-theme').name).toBe('my-theme');
    expect(convertVsCodeTheme({ name: 'x'.repeat(80) }, 'f').name).toHaveLength(64);
  });

  it('never sets environment colours, so the base keeps production red', () => {
    const blue = '#2563eb';
    const colors = {
      'editor.background': '#1e1e1e',
      ...Object.fromEntries(
        ['button.background', 'focusBorder', 'errorForeground', 'list.activeSelectionBackground'].map(
          (key) => [key, blue],
        ),
      ),
    };
    const file = convertVsCodeTheme(
      { type: 'dark', colors, tokenColors: [{ scope: 'keyword', settings: { foreground: blue } }] },
      'blue',
    );
    expect(file.env).toBeUndefined();
    const { theme, problems } = validate(file);
    expect(theme.env).toEqual(BUILTIN_THEMES.dark.env);
    expect(problems.filter((p) => p.key.startsWith('env.'))).toEqual([]);
    expect(Object.keys(theme.env)).toEqual([...ENV_TOKENS]);
  });

  it('passes colours it cannot read through, for the validator to report and replace', () => {
    const file = convertVsCodeTheme(
      { type: 'dark', colors: { 'button.background': 'rgba(0, 0, 255, 0.5)', focusBorder: 'red' } },
      'x',
    );
    const { theme, problems } = validate(file);
    expect(problems).toContainEqual(expect.objectContaining({ code: 'invalidColor', key: 'tokens.primary' }));
    expect(problems).toContainEqual(expect.objectContaining({ code: 'invalidColor', key: 'tokens.ring' }));
    expect(theme.tokens.primary).toBe(BUILTIN_THEMES.dark.tokens.primary);
  });

  it('maps only the colours in its table, reading own keys only', () => {
    const colors = Object.create({ 'editor.background': '#ff0000' }) as Record<string, string>;
    colors['editorLineNumber.foreground'] = '#123456';
    const file = convertVsCodeTheme({ type: 'dark', colors }, 'x');
    expect(file.tokens).toEqual({});
    expect(file.editor).toBeUndefined();
    expect(file.grid).toBeUndefined();
  });

  it('maps selection and statement colours to the grid and the editor', () => {
    const file = convertVsCodeTheme(
      {
        type: 'dark',
        colors: {
          'list.activeSelectionBackground': '#04395e',
          'editor.lineHighlightBackground': '#ffffff0a',
        },
      },
      'x',
    );
    expect(file.grid).toEqual({ selection: '#04395e' });
    expect(file.editor).toEqual({ 'current-statement': '#ffffff0a' });
  });
});

describe('scope matching', () => {
  const editor = (tokenColors: VsCodeTheme['tokenColors']) =>
    convertVsCodeTheme({ type: 'dark', tokenColors }, 'x').editor ?? {};

  it('reads scopes given as a string, a comma list or an array', () => {
    expect(
      editor([
        { scope: 'comment', settings: { foreground: '#111111' } },
        { scope: 'string, keyword', settings: { foreground: '#222222' } },
        { scope: ['constant.numeric', 'invalid'], settings: { foreground: '#333333' } },
      ]),
    ).toEqual({
      comment: '#111111',
      string: '#222222',
      keyword: '#222222',
      operator: '#222222', // keyword.operator, from its parent
      number: '#333333',
      error: '#333333',
    });
  });

  it('lets a rule for a parent scope colour its children', () => {
    expect(editor([{ scope: 'constant', settings: { foreground: '#444444' } }])).toEqual({
      number: '#444444',
    });
  });

  it('prefers the most specific rule, then the last', () => {
    expect(
      editor([
        { scope: 'keyword.operator', settings: { foreground: '#000001' } },
        { scope: 'keyword', settings: { foreground: '#000002' } },
        { scope: 'comment', settings: { foreground: '#000003' } },
        { scope: 'comment', settings: { foreground: '#000004' } },
      ]),
    ).toEqual({ operator: '#000001', keyword: '#000002', comment: '#000004' });
  });

  it('ignores more specific rules, descendant selectors and rules without a colour', () => {
    expect(
      editor([
        { scope: 'keyword.control', settings: { foreground: '#000001' } },
        { scope: 'source.sql keyword', settings: { foreground: '#000002' } },
        { scope: 'string', settings: {} },
        { settings: { foreground: '#000003' } },
      ]),
    ).toEqual({});
  });

  it('takes types and storage types as functions', () => {
    expect(editor([{ scope: 'storage.type', settings: { foreground: '#4ec9b0' } }])).toEqual({
      function: '#4ec9b0',
    });
  });
});

describe('normalizeVsCodeColor', () => {
  it('expands short hex and lower-cases it', () => {
    expect(normalizeVsCodeColor('#ABC')).toBe('#aabbcc');
    expect(normalizeVsCodeColor('#abcd')).toBe('#aabbccdd');
    expect(normalizeVsCodeColor(' #1E1E1E ')).toBe('#1e1e1e');
    expect(normalizeVsCodeColor('#1e1e1e80')).toBe('#1e1e1e80');
  });

  it('gives null for anything else', () => {
    for (const value of ['red', 'rgba(0,0,0,1)', '#12345', '#ggg', '', '1e1e1e']) {
      expect(normalizeVsCodeColor(value)).toBeNull();
    }
  });
});

describe('mergeVsCodeThemes', () => {
  it('lays the including theme over the included one', () => {
    expect(
      mergeVsCodeThemes(
        {
          name: 'base',
          type: 'dark',
          colors: { a: '#000000', b: '#111111' },
          tokenColors: [{ scope: 'x', settings: { foreground: '#000000' } }],
        },
        {
          name: 'top',
          colors: { b: '#222222' },
          tokenColors: [{ scope: 'y', settings: { foreground: '#111111' } }],
          include: './base.json',
        },
      ),
    ).toEqual({
      name: 'top',
      type: 'dark',
      colors: { a: '#000000', b: '#222222' },
      tokenColors: [
        { scope: 'x', settings: { foreground: '#000000' } },
        { scope: 'y', settings: { foreground: '#111111' } },
      ],
    });
  });
});

describe('isNativeThemeFile', () => {
  it('recognises a {brand} theme file', () => {
    const read = parseJsonc(readFileSync(path.join(FIXTURES, 'native/midnight.json'), 'utf8'));
    expect(read.ok && isNativeThemeFile(read.value)).toBe(true);
  });

  it('does not take a VS Code theme or other JSON for one', () => {
    expect(isNativeThemeFile(fixture('vscode/dark_vs.json'))).toBe(false);
    expect(isNativeThemeFile({ version: 1, kind: 'sepia' })).toBe(false);
    expect(isNativeThemeFile([])).toBe(false);
    expect(isNativeThemeFile(null)).toBe(false);
  });
});
