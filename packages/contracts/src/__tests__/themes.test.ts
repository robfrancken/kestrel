import { describe, expect, it } from 'vitest';

import {
  BUILTIN_THEME_IDS,
  ColorSchema,
  CustomThemeIdSchema,
  DEFAULT_THEME_FOR_KIND,
  EDITOR_TOKENS,
  ENV_TOKENS,
  GRID_TOKENS,
  RETIRED_THEME_IDS,
  ResolvedThemeSchema,
  THEME_FILE_MAX_BYTES,
  THEME_GROUPS,
  THEME_LADDER,
  ThemeFileSchema,
  ThemeIdSchema,
  ThemeProblemSchema,
  ThemeSchema,
  ThemeSummarySchema,
  UI_TOKENS,
} from '../index';

// Theming design §3 and §5; design-language design §2.2 (the ladder, status, shadow and environment-cue tokens).

const fill = (keys: readonly string[], color = '#000000') =>
  Object.fromEntries(keys.map((key) => [key, color]));

const resolved = () => ({
  id: 'graphite-light',
  name: 'Graphite Light',
  kind: 'light',
  tokens: fill(UI_TOKENS),
  editor: fill(EDITOR_TOKENS),
  grid: fill(GRID_TOKENS),
  env: fill(ENV_TOKENS),
});

/** T1's lists (theming design §3), which the design language only appends to. */
const T1_UI_TOKENS = [
  'background',
  'foreground',
  'card',
  'card-foreground',
  'popover',
  'popover-foreground',
  'primary',
  'primary-foreground',
  'secondary',
  'secondary-foreground',
  'muted',
  'muted-foreground',
  'accent',
  'accent-foreground',
  'destructive',
  'border',
  'input',
  'ring',
  'chart-1',
  'chart-2',
  'chart-3',
  'chart-4',
  'chart-5',
  'sidebar',
  'sidebar-foreground',
  'sidebar-primary',
  'sidebar-primary-foreground',
  'sidebar-accent',
  'sidebar-accent-foreground',
  'sidebar-border',
  'sidebar-ring',
  'warning',
  'success',
];
const T1_ENV_TOKENS = [
  'local',
  'local-foreground',
  'development',
  'development-foreground',
  'testing',
  'testing-foreground',
  'staging',
  'staging-foreground',
  'production',
  'production-foreground',
];

describe('token lists', () => {
  it('have 46 / 8 / 11 / 25 unique entries', () => {
    for (const [list, size] of [
      [UI_TOKENS, 46],
      [EDITOR_TOKENS, 8],
      [GRID_TOKENS, 11],
      [ENV_TOKENS, 25],
    ] as const) {
      expect(list).toHaveLength(size);
      expect(new Set(list).size).toBe(size);
    }
  });

  it('are append-only: T1 tokens first, in order, then the design language', () => {
    expect(UI_TOKENS.slice(0, 33)).toEqual(T1_UI_TOKENS);
    expect(UI_TOKENS.slice(33)).toEqual([
      'text-3',
      'line-faint',
      'accent-strong',
      'accent-soft',
      'accent-ring',
      'selection-bar',
      'success-soft',
      'warning-soft',
      'danger',
      'danger-soft',
      'neutral',
      'neutral-soft',
      'shadow',
    ]);
    expect(ENV_TOKENS.slice(0, 10)).toEqual(T1_ENV_TOKENS);
    expect(ENV_TOKENS.slice(10)).toEqual(
      ['local', 'development', 'testing', 'staging', 'production'].flatMap((tag) => [
        `${tag}-soft`,
        `${tag}-border`,
        `${tag}-text`,
      ]),
    );
  });

  it('give every rung of the colour ladder one UI token', () => {
    expect(Object.keys(THEME_LADDER)).toEqual([
      'frame',
      'surface-1',
      'surface-2',
      'surface-3',
      'line',
      'line-strong',
      'line-faint',
      'text',
      'text-2',
      'text-3',
      'accent',
      'accent-soft',
      'accent-ring',
      'primary',
      'primary-foreground',
      'selection-bar',
    ]);
    const tokens = new Set<string>(UI_TOKENS);
    for (const [rung, token] of Object.entries(THEME_LADDER)) expect(tokens.has(token), rung).toBe(true);
    // No role gets two tokens: each rung names a different token.
    expect(new Set(Object.values(THEME_LADDER)).size).toBe(16);
    // Rungs shadcn already has stay on shadcn's tokens; the spec's `accent` is `accent-strong`.
    expect(THEME_LADDER).toMatchObject({
      frame: 'sidebar',
      'surface-1': 'card',
      'surface-2': 'background',
      'surface-3': 'accent',
      line: 'border',
      'line-strong': 'input',
      text: 'foreground',
      'text-2': 'muted-foreground',
      accent: 'accent-strong',
    });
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
  it("are the design language's thirteen built-ins, in Settings order (design-language design DL3)", () => {
    expect(BUILTIN_THEME_IDS).toEqual([
      'graphite',
      'graphite-light',
      'indigo',
      'daylight',
      'glacier',
      'plum',
      'paper',
      'hc-light',
      'hc-dark',
      'solarized-light',
      'solarized-dark',
      'nord',
      'dracula',
    ]);
    expect(new Set(BUILTIN_THEME_IDS).size).toBe(13);
    expect(BUILTIN_THEME_IDS).not.toContain('light');
    expect(BUILTIN_THEME_IDS).not.toContain('dark');
  });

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

  it('a custom id is never a built-in or retired id', () => {
    for (const id of ['light', 'dark', 'graphite', 'nord'])
      expect(CustomThemeIdSchema.safeParse(id).success, id).toBe(false);
  });

  it('defaults to Graphite Light and Graphite by kind (design-language design DL1)', () => {
    expect(DEFAULT_THEME_FOR_KIND).toEqual({ light: 'graphite-light', dark: 'graphite' });
    expect(THEME_FILE_MAX_BYTES).toBe(256 * 1024);
  });
});

// The theming spec's Light and Dark are retired (design-language design DL3, §7 item 2): saved settings and custom
// files that name them keep working, and read as their Graphite twin.
describe('retired ids', () => {
  it('read as their Graphite twin', () => {
    expect(RETIRED_THEME_IDS).toEqual({ light: 'graphite-light', dark: 'graphite' });
    expect(ThemeIdSchema.parse('light')).toBe('graphite-light');
    expect(ThemeIdSchema.parse('dark')).toBe('graphite');
  });

  it('read as the twin wherever a theme id is', () => {
    const summary = { id: 'dark', name: 'Dark', kind: 'dark', source: 'builtin', problems: 0 };
    expect(ThemeSummarySchema.parse(summary).id).toBe('graphite');
    expect(ResolvedThemeSchema.parse({ ...resolved(), id: 'light' }).id).toBe('graphite-light');
    expect(ThemeSchema.parse({ id: 'light', name: 'Light', kind: 'light', tokens: {} }).id).toBe(
      'graphite-light',
    );
  });

  it('leave a custom theme called light alone', () => {
    expect(ThemeIdSchema.parse('custom:light')).toBe('custom:light');
  });

  it.each(['Light', 'DARK', 'light ', 'graphite-dark'])('are matched exactly: %j is rejected', (id) => {
    expect(ThemeIdSchema.safeParse(id).success).toBe(false);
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

  it('rejects a theme missing env.production-text', () => {
    const theme = resolved();
    delete theme.env['production-text'];
    expect(ResolvedThemeSchema.safeParse(theme).success).toBe(false);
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

describe('theme problems', () => {
  it('include envWash, an environment wash more than 18 % opaque', () => {
    const problem = {
      code: 'envWash',
      key: 'env.production-soft',
      against: null,
      ratio: null,
      required: null,
      line: null,
      replaced: true,
    };
    expect(ThemeProblemSchema.parse(problem)).toEqual(problem);
  });
});
