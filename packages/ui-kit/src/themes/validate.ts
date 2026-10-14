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

/** `group.token` keys: text, then the background it sits on (a translucent one is composited over the background). */
export const TEXT_PAIRS = [
  ['tokens.foreground', 'tokens.background'],
  ['tokens.muted-foreground', 'tokens.muted'],
  ['tokens.muted-foreground', 'grid.selection'],
  ['tokens.primary-foreground', 'tokens.primary'],
  ['tokens.popover-foreground', 'tokens.popover'],
  ['tokens.sidebar-foreground', 'tokens.sidebar'],
  ['tokens.warning', 'tokens.background'],
  ['tokens.success', 'tokens.background'],
] as const satisfies readonly (readonly [text: string, background: string])[];

const ENV_TAGS = EnvironmentTagSchema.options;

/** Non-text colours that must stand out from the background at 3:1 (WCAG 1.4.11). */
export const NON_TEXT_PAIRS: readonly (readonly [string, string])[] = [
  ['tokens.border', 'tokens.background'],
  ['tokens.input', 'tokens.background'],
  ['tokens.ring', 'tokens.background'],
  ...ENV_TAGS.map((tag) => [`env.${tag}`, 'tokens.background'] as const),
];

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
 * Checks `input` against the rules of theming design §4 and fills it from `base` (normally `baseFor(input)`).
 * Problems come in rule order: unknown keys, base, colours, text contrast, non-text contrast, badge text, hue.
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
  /** A colour as shown: composited over the background, so translucent values measure what's on screen. */
  const shown = (key: string): Rgba => over(parseColor(raw(key)) ?? background, background);
  /** `key` on the surface `against`: a translucent `key` is composited over that surface, not the page. */
  const ratio = (key: string, against: string): number =>
    contrastRatio(parseColor(raw(key)) ?? background, shown(against));

  for (const [text, against] of TEXT_PAIRS) {
    const measured = ratio(text, against);
    if (measured < textRatio) {
      problems.push(
        problem('textContrast', text, { against, ratio: twoDecimals(measured), required: textRatio }),
      );
    }
  }

  // Environment pairs that break a safety rule: replaced by the base's in a custom theme.
  const unsafeEnv = new Set<string>();
  const replace = !isBuiltinThemeId(input.id);

  for (const [key, against] of NON_TEXT_PAIRS) {
    if (decorativeBorders && DECORATIVE.has(key)) continue;
    const measured = ratio(key, against);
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

  if (!isRed(shown('env.production'))) {
    unsafeEnv.add('production');
    problems.push(problem('envHue', 'env.production', { replaced: replace }));
  }

  if (replace) {
    for (const tag of unsafeEnv) {
      for (const token of [tag, `${tag}-foreground`] as const) {
        (theme.env as Record<string, string>)[token] = (base.env as Record<string, string>)[token] ?? '';
      }
    }
  }
  return { theme, problems };
}
