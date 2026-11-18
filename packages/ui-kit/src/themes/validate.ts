import {
  EnvironmentTagSchema,
  THEME_GROUPS,
  type ResolvedTheme,
  type Theme,
  type ThemeFile,
  type ThemeGroup,
  type ThemeId,
  type ThemeProblem,
} from '@suite/contracts';

import { builtinTheme, isBuiltinThemeId } from './builtins';
import { contrastRatio, over, parseColor, toOklch, type Rgba } from './color';
import { resolveTheme } from './resolve';

// The theme validator (theming design §4, §10): pure, used by the renderer, the core and tests. Built-ins must pass
// with no problems; a custom theme always loads, with its problems listed, and environment colours that break the
// safety rules replaced by the base theme's.

export interface ValidateOptions {
  /** Text contrast required: 4.5 (WCAG AA) by default; 7 for the high-contrast built-ins. */
  textRatio?: number;
  /** `border` and `input` are decorative separators, exempt from 3:1 (default); false holds them to it. */
  decorativeBorders?: boolean;
}

/**
 * `group.token` keys: text, the background it sits on, and the page under that background (`tokens.background` when
 * left out). A translucent background is composited over its page, itself over the background. A key may end in
 * Tailwind's `/<percent>` opacity, as the class that draws it does (`tokens.neutral-soft/60`).
 */
type Pair = readonly [text: string, background: string, page?: string];

const ENV_TAGS = EnvironmentTagSchema.options;
const TONES = ['success', 'warning', 'danger'] as const;

/** The design language's text pairs (design-language design §2.2): the ladder's text tiers, pills and syntax. */
export const DESIGN_TEXT_PAIRS: readonly Pair[] = [
  ['tokens.text-3', 'tokens.background'],
  ['tokens.text-3', 'tokens.sidebar'],
  ['tokens.text-3', 'tokens.card'],
  ['tokens.muted-foreground', 'tokens.sidebar'],
  ['tokens.muted-foreground', 'tokens.card'],
  // The active rail tile: accent-soft on the frame.
  ['tokens.accent-strong', 'tokens.accent-soft', 'tokens.sidebar'],
  ['tokens.accent-strong', 'tokens.background'],
  ['tokens.success', 'tokens.success-soft'],
  ['tokens.warning', 'tokens.warning-soft'],
  ['tokens.danger', 'tokens.danger-soft'],
  ['tokens.neutral', 'tokens.neutral-soft'],
  ['tokens.destructive', 'tokens.background'],
  // Rows (axe found these under 4.5 in nine themes, dev run 2026-11-14): a highlighted palette option on neutral-soft,
  // a selected grid row on accent with its pills, and a change's pills on a neutral-soft/60 tile (a dialog's rows).
  ['tokens.text-3', 'tokens.neutral-soft'],
  ['tokens.text-3', 'tokens.neutral-soft', 'tokens.card'],
  ['tokens.text-3', 'tokens.accent'],
  ['tokens.muted-foreground', 'tokens.neutral-soft', 'tokens.accent'],
  ...TONES.map((tone) => [`tokens.${tone}`, 'tokens.accent'] as const),
  ...TONES.map((tone) => [`tokens.${tone}`, `tokens.${tone}-soft`, 'tokens.neutral-soft/60'] as const),
  ['grid.null', 'grid.selection'],
  ...['keyword', 'string', 'number', 'function', 'comment', 'operator'].map(
    (token) => [`editor.${token}`, 'tokens.background'] as const,
  ),
];

/** Text pairs: the theming spec's, then the design language's. */
export const TEXT_PAIRS: readonly Pair[] = [
  ['tokens.foreground', 'tokens.background'],
  ['tokens.muted-foreground', 'tokens.muted'],
  ['tokens.muted-foreground', 'grid.selection'],
  ['tokens.primary-foreground', 'tokens.primary'],
  ['tokens.popover-foreground', 'tokens.popover'],
  ['tokens.sidebar-foreground', 'tokens.sidebar'],
  ['tokens.warning', 'tokens.background'],
  ['tokens.success', 'tokens.background'],
  ...DESIGN_TEXT_PAIRS,
];

/** The design language's non-text pairs: the selection marks, and the cues' hairline and dots on the frame. */
export const DESIGN_NON_TEXT_PAIRS: readonly Pair[] = [
  ['tokens.selection-bar', 'tokens.background'],
  ['grid.active-cell', 'tokens.background'],
  ...ENV_TAGS.map((tag) => [`env.${tag}`, 'tokens.sidebar'] as const),
];

/** Non-text colours that must stand out from what they sit on at 3:1 (WCAG 1.4.11). */
export const NON_TEXT_PAIRS: readonly Pair[] = [
  ['tokens.border', 'tokens.background'],
  ['tokens.input', 'tokens.background'],
  ['tokens.ring', 'tokens.background'],
  ...ENV_TAGS.map((tag) => [`env.${tag}`, 'tokens.background'] as const),
  ...DESIGN_NON_TEXT_PAIRS,
];

/** The most opaque an environment's `-soft` wash may be (design-language design §3 item 5). */
export const ENV_WASH_MAX_ALPHA = 0.18;
/** The surfaces an environment pill sits on: the title bar's frame and cards (Settings, the Projects UI). */
const PILL_SURFACES = ['tokens.sidebar', 'tokens.card'] as const;
/** Each tag's tokens, replaced together by the base's when one of them breaks a safety rule. */
const ENV_SET = ['', '-foreground', '-soft', '-border', '-text'] as const;

const DECORATIVE = new Set(['tokens.border', 'tokens.input']);
const NON_TEXT_RATIO = 3;
const ENV_TEXT_RATIO = 4.5;
const PRODUCTION_MIN_CHROMA = 0.1;
const GROUPS = Object.keys(THEME_GROUPS) as ThemeGroup[];
const TOP_LEVEL = new Set<string>(['id', 'version', 'name', 'kind', 'extends', ...GROUPS]);

type Input = (Theme | ThemeFile) & { id: ThemeId };

const problem = (
  code: ThemeProblem['code'],
  key: string,
  extra: Partial<ThemeProblem> = {},
): ThemeProblem => ({
  code,
  key,
  against: null,
  ratio: null,
  required: null,
  line: null,
  replaced: false,
  ...extra,
});

/** Production's hue stays in the red family: OKLCH hue 0–40 or 340–360, chroma at least 0.1. */
function isRed(color: Rgba): boolean {
  const { c, h } = toOklch(color);
  return c >= PRODUCTION_MIN_CHROMA && (h <= 40 || h >= 340);
}

/** Two decimals, rounded down, so a reported ratio never reads as meeting what it misses. */
const twoDecimals = (ratio: number): number => Math.floor(ratio * 100) / 100;

/**
 * Checks `input` against the rules of theming design §4 and design-language design §2.2 and §3 item 5, and fills it
 * from `base` (normally `baseFor(input)`). Problems come in rule order: unknown keys, base, colours, text contrast,
 * non-text contrast, badge text, pill text, wash, hue.
 */
export function validateTheme(
  input: Input,
  base: ResolvedTheme,
  options: ValidateOptions = {},
): { theme: ResolvedTheme; problems: ThemeProblem[] } {
  const textRatio = options.textRatio ?? 4.5;
  const decorativeBorders = options.decorativeBorders ?? true;
  const problems: ThemeProblem[] = [];

  // Unknown keys: reported, ignored.
  for (const group of GROUPS) {
    const known = new Set(THEME_GROUPS[group].keys);
    for (const key of Object.keys(input[group] ?? {})) {
      if (!known.has(key)) problems.push(problem('unknownKey', `${group}.${key}`));
    }
  }
  for (const key of Object.keys(input)) {
    if (!TOP_LEVEL.has(key)) problems.push(problem('unknownKey', key));
  }

  // A retired id (`light`, `dark`) is a known base: it reads as its Graphite twin.
  if ('extends' in input && input.extends !== undefined && builtinTheme(input.extends) === null) {
    problems.push(problem('unknownBase', 'extends'));
  }

  // Colours that don't parse fall back to the base's (resolveTheme fills what's missing).
  const valid = { ...input } as Theme;
  for (const group of GROUPS) {
    const own: Record<string, unknown> = input[group] ?? {};
    const kept: Record<string, string> = {};
    for (const key of THEME_GROUPS[group].keys) {
      if (!Object.hasOwn(own, key)) continue;
      const value = own[key];
      if (typeof value === 'string' && parseColor(value)) kept[key] = value;
      else problems.push(problem('invalidColor', `${group}.${key}`, { replaced: true }));
    }
    valid[group] = kept;
  }
  const theme = resolveTheme(valid, base);

  const raw = (key: string): string => {
    const [group, token] = key.split('.') as [ThemeGroup, string];
    return (theme[group] as Record<string, string>)[token] ?? '';
  };
  const background = parseColor(theme.tokens.background) ?? { r: 1, g: 1, b: 1, a: 1 };
  const color = (key: string): Rgba => {
    const [name = key, percent] = key.split('/');
    const value = parseColor(raw(name)) ?? background;
    return percent === undefined ? value : { ...value, a: (value.a * Number(percent)) / 100 };
  };
  /** A colour as shown on `page`: composited over it, itself over the background, so translucency measures what's on screen. */
  const shown = (key: string, page = 'tokens.background'): Rgba =>
    over(color(key), page === 'tokens.background' ? background : shown(page));
  /** `key` on the surface `against` (over `page`): a translucent `key` is composited over that surface, not the page. */
  const ratio = (key: string, against: string, page?: string): number =>
    contrastRatio(color(key), shown(against, page));

  for (const [text, against, page] of TEXT_PAIRS) {
    const measured = ratio(text, against, page);
    if (measured < textRatio) {
      problems.push(
        problem('textContrast', text, { against, ratio: twoDecimals(measured), required: textRatio }),
      );
    }
  }

  // Environment pairs that break a safety rule: replaced by the base's in a custom theme.
  const unsafeEnv = new Set<string>();
  const replace = !isBuiltinThemeId(input.id);

  for (const [key, against, page] of NON_TEXT_PAIRS) {
    if (decorativeBorders && DECORATIVE.has(key)) continue;
    const measured = ratio(key, against, page);
    if (measured >= NON_TEXT_RATIO) continue;
    const env = key.startsWith('env.');
    if (env) unsafeEnv.add(key.slice('env.'.length));
    problems.push(
      problem('nonTextContrast', key, {
        against,
        ratio: twoDecimals(measured),
        required: NON_TEXT_RATIO,
        replaced: env && replace,
      }),
    );
  }

  for (const tag of ENV_TAGS) {
    const measured = ratio(`env.${tag}-foreground`, `env.${tag}`);
    if (measured >= ENV_TEXT_RATIO) continue;
    unsafeEnv.add(tag);
    problems.push(
      problem('envContrast', `env.${tag}-foreground`, {
        against: `env.${tag}`,
        ratio: twoDecimals(measured),
        required: ENV_TEXT_RATIO,
        replaced: replace,
      }),
    );
  }

  // The pill's text on its wash, wherever the pill sits: the lower of the two surfaces is reported.
  for (const tag of ENV_TAGS) {
    const measured = Math.min(
      ...PILL_SURFACES.map((page) => ratio(`env.${tag}-text`, `env.${tag}-soft`, page)),
    );
    if (measured >= ENV_TEXT_RATIO) continue;
    unsafeEnv.add(tag);
    problems.push(
      problem('envContrast', `env.${tag}-text`, {
        against: `env.${tag}-soft`,
        ratio: twoDecimals(measured),
        required: ENV_TEXT_RATIO,
        replaced: replace,
      }),
    );
  }

  for (const tag of ENV_TAGS) {
    if (color(`env.${tag}-soft`).a <= ENV_WASH_MAX_ALPHA) continue;
    unsafeEnv.add(tag);
    problems.push(problem('envWash', `env.${tag}-soft`, { replaced: replace }));
  }

  for (const key of ['env.production', 'env.production-text']) {
    if (isRed(shown(key))) continue;
    unsafeEnv.add('production');
    problems.push(problem('envHue', key, { replaced: replace }));
  }

  if (replace) {
    for (const tag of unsafeEnv) {
      for (const suffix of ENV_SET) {
        const token = `${tag}${suffix}`;
        (theme.env as Record<string, string>)[token] = (base.env as Record<string, string>)[token] ?? '';
      }
    }
  }
  return { theme, problems };
}
