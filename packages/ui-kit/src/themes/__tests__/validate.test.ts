import {
  BUILTIN_THEME_IDS,
  EnvironmentTagSchema,
  type Theme,
  type ThemeFile,
  type ThemeId,
  type ThemeProblem,
} from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { BUILTIN_THEMES } from '../builtins';
import {
  DESIGN_NON_TEXT_PAIRS,
  DESIGN_TEXT_PAIRS,
  ENV_WASH_MAX_ALPHA,
  NON_TEXT_PAIRS,
  TEXT_PAIRS,
  validateTheme,
} from '../validate';

const light = BUILTIN_THEMES['graphite-light'];
const dark = BUILTIN_THEMES.graphite;

/** A custom theme over Graphite Light that changes only what's given. */
const custom = (overrides: Partial<Theme> = {}): Theme => ({
  id: 'custom:test',
  name: 'Test',
  kind: 'light',
  tokens: {},
  ...overrides,
});

const TAGS = EnvironmentTagSchema.options;

const codes = (problems: ThemeProblem[]): string[] => problems.map((p) => `${p.code} ${p.key}`);

describe('validateTheme', () => {
  it('passes a theme that changes nothing', () => {
    expect(validateTheme(custom(), light).problems).toEqual([]);
  });

  describe('unknown keys', () => {
    it('reports and ignores keys outside the token lists', () => {
      const file: ThemeFile & { id: ThemeId } = {
        version: 1,
        id: 'custom:test',
        name: 'Test',
        kind: 'light',
        tokens: { bogus: '#000000' },
        colors: {},
      };
      const { theme, problems } = validateTheme(file, light);
      expect(problems).toEqual([
        expect.objectContaining({ code: 'unknownKey', key: 'tokens.bogus', replaced: false }),
        expect.objectContaining({ code: 'unknownKey', key: 'colors', replaced: false }),
      ]);
      expect(theme.tokens).not.toHaveProperty('bogus');
    });
  });

  describe('extends', () => {
    const file = (base?: string): ThemeFile & { id: ThemeId } => ({
      version: 1,
      id: 'custom:test',
      name: 'Test',
      kind: 'dark',
      ...(base === undefined ? {} : { extends: base }),
    });

    it('reports an extends that is not a built-in', () => {
      expect(codes(validateTheme(file('nope'), dark).problems)).toEqual(['unknownBase extends']);
      expect(codes(validateTheme(file('custom:other'), dark).problems)).toEqual(['unknownBase extends']);
    });

    it('accepts a built-in or no extends', () => {
      expect(validateTheme(file('graphite'), dark).problems).toEqual([]);
      expect(validateTheme(file(), dark).problems).toEqual([]);
    });

    it('accepts a retired id, which reads as its Graphite twin (design-language design DL3)', () => {
      expect(validateTheme(file('dark'), dark).problems).toEqual([]);
      expect(validateTheme(file('light'), light).problems).toEqual([]);
    });
  });

  describe('colours', () => {
    it("uses the base's value for a colour that doesn't parse", () => {
      const { theme, problems } = validateTheme(custom({ tokens: { primary: 'red' } }), light);
      expect(problems).toEqual([
        {
          code: 'invalidColor',
          key: 'tokens.primary',
          against: null,
          ratio: null,
          required: null,
          line: null,
          replaced: true,
        },
      ]);
      expect(theme.tokens.primary).toBe(light.tokens.primary);
    });

    it('rejects values that are not strings', () => {
      const file = { version: 1, id: 'custom:test', name: 'Test', kind: 'light', editor: { keyword: 12 } };
      const { problems } = validateTheme(file as unknown as ThemeFile & { id: ThemeId }, light);
      expect(codes(problems)).toEqual(['invalidColor editor.keyword']);
    });

    it('keeps hex and oklch() colours', () => {
      const { theme, problems } = validateTheme(
        custom({ tokens: { primary: '#123456' }, editor: { keyword: 'oklch(0.4 0.2 260)' } }),
        light,
      );
      expect(problems).toEqual([]);
      expect(theme.tokens.primary).toBe('#123456');
      expect(theme.editor.keyword).toBe('oklch(0.4 0.2 260)');
    });
  });

  describe('text contrast', () => {
    it('reports low contrast and keeps the value', () => {
      const { theme, problems } = validateTheme(custom({ tokens: { foreground: '#aaaaaa' } }), light);
      expect(problems).toEqual([
        {
          code: 'textContrast',
          key: 'tokens.foreground',
          against: 'tokens.background',
          ratio: 2.32,
          required: 4.5,
          line: null,
          replaced: false,
        },
      ]);
      expect(theme.tokens.foreground).toBe('#aaaaaa');
    });

    it("checks every text pair: the theming spec's, then the design language's", () => {
      const pairs = TEXT_PAIRS.map(([text, ...layers]) => `${text}/${layers.join(' on ')}`);
      expect(pairs).toEqual([
        'tokens.foreground/tokens.background',
        'tokens.muted-foreground/tokens.muted',
        'tokens.muted-foreground/grid.selection',
        'tokens.primary-foreground/tokens.primary',
        'tokens.popover-foreground/tokens.popover',
        'tokens.sidebar-foreground/tokens.sidebar',
        'tokens.warning/tokens.background',
        'tokens.success/tokens.background',
        'tokens.text-3/tokens.background',
        'tokens.text-3/tokens.sidebar',
        'tokens.text-3/tokens.card',
        'tokens.muted-foreground/tokens.sidebar',
        'tokens.muted-foreground/tokens.card',
        'tokens.accent-strong/tokens.accent-soft on tokens.sidebar',
        'tokens.accent-strong/tokens.background',
        'tokens.success/tokens.success-soft',
        'tokens.warning/tokens.warning-soft',
        'tokens.danger/tokens.danger-soft',
        'tokens.neutral/tokens.neutral-soft',
        'tokens.destructive/tokens.background',
        'tokens.text-3/tokens.neutral-soft',
        'tokens.text-3/tokens.neutral-soft on tokens.card',
        'tokens.text-3/tokens.accent',
        'tokens.muted-foreground/tokens.neutral-soft on tokens.accent',
        'tokens.success/tokens.accent',
        'tokens.warning/tokens.accent',
        'tokens.danger/tokens.accent',
        'tokens.success/tokens.success-soft on tokens.neutral-soft/60',
        'tokens.warning/tokens.warning-soft on tokens.neutral-soft/60',
        'tokens.danger/tokens.danger-soft on tokens.neutral-soft/60',
        'grid.null/grid.selection',
        'editor.keyword/tokens.background',
        'editor.string/tokens.background',
        'editor.number/tokens.background',
        'editor.function/tokens.background',
        'editor.comment/tokens.background',
        'editor.operator/tokens.background',
      ]);
      expect(TEXT_PAIRS.slice(-DESIGN_TEXT_PAIRS.length)).toEqual(DESIGN_TEXT_PAIRS);
      const { problems } = validateTheme(
        custom({ tokens: { warning: '#f59e0b', success: '#4ade80' } }),
        light,
      );
      expect(problems.map((p) => `${p.key}/${p.against}`)).toEqual([
        'tokens.warning/tokens.background',
        'tokens.success/tokens.background',
        'tokens.success/tokens.success-soft',
        'tokens.warning/tokens.warning-soft',
        'tokens.success/tokens.accent',
        'tokens.warning/tokens.accent',
        'tokens.success/tokens.success-soft',
        'tokens.warning/tokens.warning-soft',
      ]);
    });

    it('reports faint tertiary text on the panel, the frame and cards (design language §2.2)', () => {
      const { problems } = validateTheme(custom({ tokens: { 'text-3': '#b0b0b8' } }), light);
      expect(problems.map((p) => `${p.code} ${p.key}/${p.against}`)).toEqual([
        'textContrast tokens.text-3/tokens.background',
        'textContrast tokens.text-3/tokens.sidebar',
        'textContrast tokens.text-3/tokens.card',
        'textContrast tokens.text-3/tokens.neutral-soft',
        'textContrast tokens.text-3/tokens.neutral-soft',
        'textContrast tokens.text-3/tokens.accent',
      ]);
    });

    it('reads muted text and pills on a highlighted row, a selected one and a change’s tile (dev run 2026-11-14)', () => {
      // Graphite's text-3 before the fix, on the palette's highlighted option over the page (axe: 4.28) and a card.
      const { problems } = validateTheme({ ...dark, tokens: { ...dark.tokens, 'text-3': '#8b8b91' } }, dark);
      expect(problems.map((p) => `${p.key}/${p.against} ${p.ratio}`)).toEqual([
        'tokens.text-3/tokens.neutral-soft 4.29',
        'tokens.text-3/tokens.neutral-soft 4.49',
      ]);
      // A pill on the review's neutral-soft/60 tile: this fill reads on the page (4.72) but not on the tile (4.45, rounded down).
      const onTile = validateTheme(custom({ tokens: { 'success-soft': '#16a34a5c' } }), light);
      expect(onTile.problems.map((p) => `${p.key}/${p.against} ${p.ratio}`)).toEqual([
        'tokens.success/tokens.success-soft 4.45',
      ]);
    });

    it('measures text on a translucent accent-soft over the frame, not the page', () => {
      // A dark frame under a light panel: the selected rail tile is dark, so dark accent text fails there only.
      const { problems } = validateTheme(
        custom({ tokens: { sidebar: '#333336', 'sidebar-foreground': '#ffffff' } }),
        light,
      );
      const accent = problems.filter((p) => p.key === 'tokens.accent-strong');
      expect(accent).toEqual([
        expect.objectContaining({ code: 'textContrast', against: 'tokens.accent-soft', required: 4.5 }),
      ]);
    });

    it('reads status pill text on its soft fill', () => {
      const { problems } = validateTheme(custom({ tokens: { 'danger-soft': '#f87171' } }), light);
      // On the page, then on a change's tile.
      expect(problems).toEqual([
        expect.objectContaining({
          code: 'textContrast',
          key: 'tokens.danger',
          against: 'tokens.danger-soft',
        }),
        expect.objectContaining({
          code: 'textContrast',
          key: 'tokens.danger',
          against: 'tokens.danger-soft',
        }),
      ]);
    });

    it('reads every syntax colour on the editor background', () => {
      const { problems } = validateTheme(custom({ editor: { keyword: '#c4b5fd' } }), light);
      expect(codes(problems)).toEqual(['textContrast editor.keyword']);
    });

    it('measures against a translucent grid selection composited over the background', () => {
      // Fully transparent: the row shows the background, whatever the selection's own colour.
      expect(validateTheme(custom({ grid: { selection: '#0000ff00' } }), light).problems).toEqual([]);
      const { problems } = validateTheme(custom({ grid: { selection: '#00000080' } }), light);
      expect(codes(problems)).toEqual(['textContrast tokens.muted-foreground', 'textContrast grid.null']);
      expect(problems.map((p) => p.against)).toEqual(['grid.selection', 'grid.selection']);
    });

    it('measures translucent text over the surface it sits on, not the page background', () => {
      const theme: Theme = {
        id: 'custom:test',
        name: 'Test',
        kind: 'dark',
        tokens: { background: '#333333', sidebar: '#000000', 'sidebar-foreground': '#ffffff66' },
      };
      const { problems } = validateTheme(theme, dark);
      // 40% white over black is #666666: 3.658:1 on the black sidebar, reported rounded down.
      expect(problems).toContainEqual(
        expect.objectContaining({ code: 'textContrast', key: 'tokens.sidebar-foreground', ratio: 3.65 }),
      );
    });

    it('applies a higher text ratio when asked', () => {
      const theme = custom({ tokens: { foreground: '#595959' } }); // 7.0:1 on white
      expect(validateTheme(theme, light).problems).toEqual([]);
      const strict = custom({ tokens: { foreground: '#666666' } }); // 5.74:1
      expect(validateTheme(strict, light).problems).toEqual([]);
      expect(codes(validateTheme(strict, light, { textRatio: 7 }).problems)).toContain(
        'textContrast tokens.foreground',
      );
    });
  });

  describe('non-text contrast', () => {
    it('checks the ring, borders, the selection marks and every environment colour on the panel and the frame', () => {
      expect(NON_TEXT_PAIRS.map(([key, against]) => `${key}/${against}`)).toEqual([
        'tokens.border/tokens.background',
        'tokens.input/tokens.background',
        'tokens.ring/tokens.background',
        'env.local/tokens.background',
        'env.development/tokens.background',
        'env.testing/tokens.background',
        'env.staging/tokens.background',
        'env.production/tokens.background',
        'tokens.selection-bar/tokens.background',
        'grid.active-cell/tokens.background',
        'env.local/tokens.sidebar',
        'env.development/tokens.sidebar',
        'env.testing/tokens.sidebar',
        'env.staging/tokens.sidebar',
        'env.production/tokens.sidebar',
      ]);
      expect(NON_TEXT_PAIRS.slice(-DESIGN_NON_TEXT_PAIRS.length)).toEqual(DESIGN_NON_TEXT_PAIRS);
    });

    it('reports a selection bar or active cell that disappears into the panel', () => {
      const { problems } = validateTheme(
        custom({ tokens: { 'selection-bar': '#e4e4e7' }, grid: { 'active-cell': '#d4d4d8' } }),
        light,
      );
      expect(codes(problems)).toEqual([
        'nonTextContrast tokens.selection-bar',
        'nonTextContrast grid.active-cell',
      ]);
    });

    it('reports a faint focus ring', () => {
      const { problems } = validateTheme(custom({ tokens: { ring: '#e0e0e0' } }), light);
      expect(problems).toEqual([
        expect.objectContaining({ code: 'nonTextContrast', key: 'tokens.ring', required: 3 }),
      ]);
    });

    it('treats borders as decorative unless told otherwise', () => {
      const faint = custom({ tokens: { border: '#f5f5f5', input: '#eeeeee' } });
      expect(validateTheme(faint, light).problems).toEqual([]);
      expect(codes(validateTheme(faint, light, { decorativeBorders: false }).problems)).toEqual([
        'nonTextContrast tokens.border',
        'nonTextContrast tokens.input',
      ]);
    });
  });

  describe('environment safety', () => {
    /** A custom environment set: every one of the tag's five tokens is its own, so a replacement shows. */
    const cues = (tag: string, color: string, rest: Partial<Record<string, string>> = {}) => ({
      [tag]: color,
      [`${tag}-foreground`]: '#ffffff',
      [`${tag}-soft`]: `${color}12`,
      [`${tag}-border`]: `${color}47`,
      [`${tag}-text`]: '#18181b',
      ...rest,
    });
    const baseSet = (tag: string) =>
      Object.fromEntries(
        [tag, `${tag}-foreground`, `${tag}-soft`, `${tag}-border`, `${tag}-text`].map((key) => [
          key,
          (light.env as Record<string, string>)[key],
        ]),
      );

    it("replaces an environment colour that disappears into the panel and the frame with the base's set", () => {
      const { theme, problems } = validateTheme(
        custom({ env: cues('testing', '#f0f0ff', { 'testing-foreground': '#000000' }) }),
        light,
      );
      expect(problems).toEqual([
        expect.objectContaining({
          code: 'nonTextContrast',
          key: 'env.testing',
          against: 'tokens.background',
          replaced: true,
        }),
        expect.objectContaining({
          code: 'nonTextContrast',
          key: 'env.testing',
          against: 'tokens.sidebar',
          replaced: true,
        }),
      ]);
      expect(theme.env).toMatchObject(baseSet('testing'));
    });

    it('replaces an environment colour that disappears into the frame only', () => {
      // The title-bar hairline and the pill's dot sit on the frame.
      const frame = {
        sidebar: '#7c7c84',
        'sidebar-foreground': '#000000',
        'text-3': '#000000',
        'muted-foreground': '#3f3f46',
      };
      const { theme, problems } = validateTheme(
        custom({
          tokens: frame,
          env: cues('local', '#808088', { 'local-foreground': '#000000', 'local-text': '#000000' }),
        }),
        light,
      );
      expect(problems.filter((p) => p.key.startsWith('env.local'))).toEqual([
        expect.objectContaining({
          code: 'nonTextContrast',
          key: 'env.local',
          against: 'tokens.sidebar',
          replaced: true,
        }),
      ]);
      expect(theme.env).toMatchObject(baseSet('local'));
    });

    it('replaces badge text that is hard to read on its colour', () => {
      const { theme, problems } = validateTheme(
        custom({ env: cues('staging', '#b45309', { 'staging-foreground': '#fbbf24' }) }),
        light,
      );
      expect(problems).toEqual([
        expect.objectContaining({
          code: 'envContrast',
          key: 'env.staging-foreground',
          against: 'env.staging',
          required: 4.5,
          replaced: true,
        }),
      ]);
      expect(theme.env).toMatchObject(baseSet('staging'));
    });

    it("replaces pill text that is hard to read on its wash, over the frame or a card, with the base's set", () => {
      const { theme, problems } = validateTheme(
        custom({ env: cues('staging', '#b45309', { 'staging-text': '#f59e0b' }) }),
        light,
      );
      expect(problems).toEqual([
        expect.objectContaining({
          code: 'envContrast',
          key: 'env.staging-text',
          against: 'env.staging-soft',
          required: 4.5,
          replaced: true,
        }),
      ]);
      expect(theme.env).toMatchObject(baseSet('staging'));
      expect(validateTheme(custom({ env: cues('staging', '#b45309') }), light).problems).toEqual([]);
    });

    it(`keeps the wash faint: a -soft above ${ENV_WASH_MAX_ALPHA * 100} % opacity goes back to the base's set`, () => {
      // 0x2d / 255 = 17.6 %, 0x2e / 255 = 18.04 %.
      const at = (alpha: string) =>
        validateTheme(
          custom({
            env: cues('production', '#e11d48', {
              'production-soft': `#e11d48${alpha}`,
              'production-text': '#881337',
            }),
          }),
          light,
        );
      expect(at('2d').problems).toEqual([]);
      const { theme, problems } = at('80');
      expect(problems).toContainEqual(
        expect.objectContaining({ code: 'envWash', key: 'env.production-soft', replaced: true }),
      );
      expect(problems.every((p) => p.key.startsWith('env.production'))).toBe(true);
      expect(theme.env).toMatchObject(baseSet('production'));
      expect(codes(at('2e').problems)).toEqual(['envWash env.production-soft']);
    });

    it('keeps production red: a blue production goes back to the base red', () => {
      const { theme, problems } = validateTheme(custom({ env: { production: '#2563eb' } }), light);
      expect(codes(problems)).toEqual(['envHue env.production']);
      expect(problems[0]?.replaced).toBe(true);
      expect(theme.env.production).toBe(light.env.production);
    });

    it("keeps production's pill text red too", () => {
      const { theme, problems } = validateTheme(
        custom({ env: cues('production', '#dc2626', { 'production-text': '#1d4ed8' }) }),
        light,
      );
      expect(problems).toEqual([
        expect.objectContaining({ code: 'envHue', key: 'env.production-text', replaced: true }),
      ]);
      expect(theme.env).toMatchObject(baseSet('production'));
      expect(
        validateTheme(custom({ env: cues('production', '#dc2626', { 'production-text': '#991b1b' }) }), light)
          .problems,
      ).toEqual([]);
    });

    it('needs a saturated red, not a grey one', () => {
      const { problems } = validateTheme(
        custom({ env: { production: '#7a6a6a', 'production-foreground': '#ffffff' } }),
        light,
      );
      expect(codes(problems)).toEqual(['envHue env.production']);
    });

    it('accepts reds on both sides of 0°', () => {
      expect(validateTheme(custom({ env: { production: '#c4123a' } }), light).problems).toEqual([]); // ≈ 18°
      expect(validateTheme(custom({ env: { production: '#c0136a' } }), light).problems).toEqual([]); // ≈ 359°
    });

    // The D1 plan's Review Focus 4: ENV_TOKENS also lists each tag's cue tokens, which are not tags.
    it('checks exactly the five environment tags', () => {
      const { problems } = validateTheme(custom({ env: { 'local-border': '#000000' } }), light);
      expect(problems).toEqual([]);
      // Every tag white with white badge text: each tag fails each rule once per surface, and nothing else is a tag.
      const white = Object.fromEntries(
        TAGS.flatMap((tag) => [tag, `${tag}-foreground`]).map((k) => [k, '#ffffff']),
      );
      const { problems: all } = validateTheme(custom({ env: white }), light);
      const keys = (code: string) => all.filter((p) => p.code === code).map((p) => p.key);
      expect(keys('nonTextContrast')).toEqual([
        ...TAGS.map((tag) => `env.${tag}`),
        ...TAGS.map((tag) => `env.${tag}`),
      ]);
      expect(keys('envContrast')).toEqual(TAGS.map((tag) => `env.${tag}-foreground`));
    });

    it("reports a built-in's own problems without replacing anything", () => {
      const broken = { ...light, env: { ...light.env, production: '#2563eb' } };
      const { theme, problems } = validateTheme(broken, light);
      expect(problems).toEqual([expect.objectContaining({ code: 'envHue', replaced: false })]);
      expect(theme.env.production).toBe('#2563eb');
    });
  });

  // Design-language D5: every built-in is on the ladder, so a custom theme inherits no problem from any base.
  it.each(BUILTIN_THEME_IDS)('passes a custom theme over %s that changes nothing', (id) => {
    const base = BUILTIN_THEMES[id];
    expect(validateTheme(custom({ kind: base.kind }), base).problems).toEqual([]);
  });

  it("doesn't change its input or the base", () => {
    const input = custom({ tokens: { primary: 'red' }, env: { production: '#2563eb' } });
    const before = structuredClone(input);
    const baseBefore = structuredClone(light);
    validateTheme(input, light);
    expect(input).toEqual(before);
    expect(light).toEqual(baseBefore);
  });
});
