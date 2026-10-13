import { describe, expect, it } from 'vitest';

import {
  BUILTIN_THEME_IDS,
  ColorSchema,
  CustomThemeIdSchema,
  DEFAULT_THEME_FOR_KIND,
  EDITOR_TOKENS,
  ENV_TOKENS,
  GRID_TOKENS,
  ResolvedThemeSchema,
  THEME_FILE_MAX_BYTES,
  THEME_GROUPS,
  ThemeFileSchema,
  ThemeIdSchema,
  ThemeSchema,
  UI_TOKENS,
} from '../index';

// Theming design §3 and §5.

const fill = (keys: readonly string[], color = '#000000') =>
  Object.fromEntries(keys.map((key) => [key, color]));

const resolved = () => ({
  id: 'light',
  name: 'Light',
  kind: 'light',
  tokens: fill(UI_TOKENS),
  editor: fill(EDITOR_TOKENS),
  grid: fill(GRID_TOKENS),
  env: fill(ENV_TOKENS),
});

describe('token lists', () => {
  it('have 33 / 8 / 11 / 10 unique entries', () => {
    for (const [list, size] of [
      [UI_TOKENS, 33],
      [EDITOR_TOKENS, 8],
      [GRID_TOKENS, 11],
      [ENV_TOKENS, 10],
    ] as const) {
      expect(list).toHaveLength(size);
      expect(new Set(list).size).toBe(size);
    }
  });

  it('map each group to its CSS prefix and list', () => {
    expect(THEME_GROUPS).toEqual({
      tokens: { prefix: '--', keys: UI_TOKENS },
      editor: { prefix: '--editor-', keys: EDITOR_TOKENS },
      grid: { prefix: '--grid-', keys: GRID_TOKENS },
      env: { prefix: '--env-', keys: ENV_TOKENS },
    });
  });
});

describe('ColorSchema', () => {
  it.each([
    '#0a0a0a',
    '#0a0a0aff',
    'oklch(0.145 0 0)',
    'oklch(1 0 0 / 10%)',
    'oklch(62.3% 0.214 259.8 / 0.15)',
  ])('accepts %s', (color) => expect(ColorSchema.safeParse(color).success).toBe(true));
  it.each(['#fff', 'red', 'rgb(0,0,0)', 'oklch(0.1 0 0', 'var(--x)', ''])('rejects %j', (color) =>
    expect(ColorSchema.safeParse(color).success).toBe(false),
  );
});

describe('theme ids', () => {
  it.each([...BUILTIN_THEME_IDS, 'custom:Midnight', 'custom:my-theme.v2', 'custom:My Theme'])(
    'accepts %s',
    (id) => expect(ThemeIdSchema.safeParse(id).success).toBe(true),
  );

  it.each([
    'custom:../settings',
    'custom:a..b',
    'custom:a/b',
    'custom:a\\b',
    'custom:.hidden',
    'custom:',
    `custom:${'a'.repeat(65)}`,
    'solarized',
    'Light',
    '',
  ])('rejects path-like custom ids and unknown built-ins: %j', (id) => {
    expect(ThemeIdSchema.safeParse(id).success).toBe(false);
    expect(CustomThemeIdSchema.safeParse(id).success).toBe(false);
  });

  it('accepts a 64-character custom name', () => {
    expect(CustomThemeIdSchema.safeParse(`custom:${'a'.repeat(64)}`).success).toBe(true);
  });

  it('a custom id is never a built-in id', () => {
    expect(CustomThemeIdSchema.safeParse('light').success).toBe(false);
  });

  it('defaults to light and dark by kind', () => {
    expect(DEFAULT_THEME_FOR_KIND).toEqual({ light: 'light', dark: 'dark' });
    expect(THEME_FILE_MAX_BYTES).toBe(256 * 1024);
  });
});

describe('ThemeFile is lenient about keys, strict about version and kind', () => {
  const example = {
    version: 1,
    name: 'Midnight',
    kind: 'dark',
    extends: 'nord',
    tokens: { primary: '#88c0d0' },
    editor: { keyword: '#b48ead' },
  };

  it('accepts the spec example', () => {
    expect(ThemeFileSchema.parse(example)).toEqual(example);
  });

  it('keeps unknown keys and bases for the validator to report', () => {
    const file = { ...example, extends: 'nope', tokens: { glow: '#000000' }, author: 'someone' };
    expect(ThemeFileSchema.parse(file)).toEqual(file);
  });

  it.each([
    ['version 2', { ...example, version: 2 }],
    ['no kind', { ...example, kind: undefined }],
    ['an empty name', { ...example, name: '' }],
    ['a long name', { ...example, name: 'x'.repeat(65) }],
    ['a non-string token', { ...example, tokens: { primary: 1 } }],
  ])('rejects %s', (_, file) => expect(ThemeFileSchema.safeParse(file).success).toBe(false));
});

describe('resolved themes are complete', () => {
  it('accepts every token of every group', () => {
    expect(ResolvedThemeSchema.safeParse(resolved()).success).toBe(true);
  });

  it('rejects a theme missing grid.null', () => {
    const theme = resolved();
    delete theme.grid['null'];
    expect(ResolvedThemeSchema.safeParse(theme).success).toBe(false);
  });

  it('rejects an invalid colour', () => {
    const theme = resolved();
    theme.tokens['background'] = 'red';
    expect(ResolvedThemeSchema.safeParse(theme).success).toBe(false);
  });

  it('a Theme may set only some tokens and no other groups', () => {
    expect(ThemeSchema.safeParse({ id: 'custom:x', name: 'X', kind: 'dark', tokens: {} }).success).toBe(true);
    expect(
      ThemeSchema.safeParse({ id: 'custom:x', name: 'X', kind: 'dark', tokens: { glow: '#000000' } }).success,
    ).toBe(false);
  });
});
