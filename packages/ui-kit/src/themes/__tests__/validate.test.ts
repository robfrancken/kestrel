import {
  EnvironmentTagSchema,
  type Theme,
  type ThemeFile,
  type ThemeId,
  type ThemeProblem,
} from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { BUILTIN_THEMES } from '../builtins';
import { NON_TEXT_PAIRS, TEXT_PAIRS, validateTheme } from '../validate';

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
      expect(validateTheme(file('nord'), BUILTIN_THEMES.nord).problems).toEqual([]);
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

    it('checks every text pair', () => {
      const pairs = TEXT_PAIRS.map(([text, background]) => `${text}/${background}`);
      expect(pairs).toEqual([
        'tokens.foreground/tokens.background',
        'tokens.muted-foreground/tokens.muted',
        'tokens.muted-foreground/grid.selection',
        'tokens.primary-foreground/tokens.primary',
        'tokens.popover-foreground/tokens.popover',
        'tokens.sidebar-foreground/tokens.sidebar',
        'tokens.warning/tokens.background',
        'tokens.success/tokens.background',
      ]);
      const { problems } = validateTheme(
        custom({ tokens: { warning: '#f59e0b', success: '#4ade80' } }),
        light,
      );
      expect(codes(problems)).toEqual(['textContrast tokens.warning', 'textContrast tokens.success']);
    });

    it('measures against a translucent grid selection composited over the background', () => {
      // Fully transparent: the row shows the background, whatever the selection's own colour.
      expect(validateTheme(custom({ grid: { selection: '#0000ff00' } }), light).problems).toEqual([]);
      const { problems } = validateTheme(custom({ grid: { selection: '#00000080' } }), light);
      expect(codes(problems)).toEqual(['textContrast tokens.muted-foreground']);
      expect(problems[0]?.against).toBe('grid.selection');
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
    it('checks the ring, borders and every environment colour against the background', () => {
      expect(NON_TEXT_PAIRS.map(([key, against]) => `${key}/${against}`)).toEqual([
        'tokens.border/tokens.background',
        'tokens.input/tokens.background',
        'tokens.ring/tokens.background',
        'env.local/tokens.background',
        'env.development/tokens.background',
        'env.testing/tokens.background',
        'env.staging/tokens.background',
        'env.production/tokens.background',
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
    it('replaces an environment colour that disappears into the background with the base pair', () => {
      const { theme, problems } = validateTheme(
        custom({ env: { testing: '#f0f0ff', 'testing-foreground': '#000000' } }),
        light,
      );
      expect(problems).toEqual([
        expect.objectContaining({ code: 'nonTextContrast', key: 'env.testing', replaced: true }),
      ]);
      expect(theme.env.testing).toBe(light.env.testing);
      expect(theme.env['testing-foreground']).toBe(light.env['testing-foreground']);
    });

    it('replaces badge text that is hard to read on its colour', () => {
      const { theme, problems } = validateTheme(custom({ env: { 'staging-foreground': '#ffffff' } }), light);
      expect(problems).toEqual([
        expect.objectContaining({
          code: 'envContrast',
          key: 'env.staging-foreground',
          against: 'env.staging',
          required: 4.5,
          replaced: true,
        }),
      ]);
      expect(theme.env['staging-foreground']).toBe(light.env['staging-foreground']);
    });

    it('keeps production red: a blue production goes back to the base red', () => {
      const { theme, problems } = validateTheme(custom({ env: { production: '#2563eb' } }), light);
      expect(codes(problems)).toEqual(['envHue env.production']);
      expect(problems[0]?.replaced).toBe(true);
      expect(theme.env.production).toBe(light.env.production);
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
      const { problems } = validateTheme(custom({ env: { 'local-soft': '#000000' } }), light);
      expect(problems).toEqual([]);
      // Every tag white with white badge text: each tag fails both rules once, and nothing else is a tag.
      const white = Object.fromEntries(
        TAGS.flatMap((tag) => [tag, `${tag}-foreground`]).map((k) => [k, '#ffffff']),
      );
      const { problems: all } = validateTheme(custom({ env: white }), light);
      const keys = (code: string) => all.filter((p) => p.code === code).map((p) => p.key);
      expect(keys('nonTextContrast')).toEqual(TAGS.map((tag) => `env.${tag}`));
      expect(keys('envContrast')).toEqual(TAGS.map((tag) => `env.${tag}-foreground`));
    });

    it("reports a built-in's own problems without replacing anything", () => {
      const broken = { ...light, env: { ...light.env, production: '#2563eb' } };
      const { theme, problems } = validateTheme(broken, light);
      expect(problems).toEqual([expect.objectContaining({ code: 'envHue', replaced: false })]);
      expect(theme.env.production).toBe('#2563eb');
    });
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
