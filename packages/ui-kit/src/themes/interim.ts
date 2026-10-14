import {
  BUILTIN_THEME_IDS,
  EnvironmentTagSchema,
  type BuiltinThemeId,
  type Color,
  type EnvironmentTag,
  type EnvToken,
  type ResolvedTheme,
  type ThemeKind,
  type UiToken,
} from '@suite/contracts';

// Design-language D1: the tokens D1 added, derived from each legacy palette's own until D5 authors it on the ladder
// (D2 did the Graphite twins). Nothing looks different: no existing token changes, and the five new ids copy their
// kind's Graphite twin, hidden from Settings, axe and the gallery. D5 deletes this file.

/** Each UI token D1 added, and the existing token it copies for now. */
const COPIES = {
  'text-3': 'muted-foreground',
  'line-faint': 'border',
  'accent-strong': 'foreground',
  'accent-soft': 'accent',
  'accent-ring': 'ring',
  'selection-bar': 'primary',
  'success-soft': 'muted',
  'warning-soft': 'muted',
  danger: 'destructive',
  'danger-soft': 'muted',
  neutral: 'muted-foreground',
  'neutral-soft': 'muted',
} as const satisfies Partial<Record<UiToken, UiToken>>;

type DesignUiToken = keyof typeof COPIES | 'shadow';
type CueToken = `${EnvironmentTag}-${'soft' | 'border' | 'text'}`;

/** A built-in written before design-language D1: every token except the ones D1 added. */
export type LegacyTheme = Omit<ResolvedTheme, 'tokens' | 'env'> & {
  tokens: Record<Exclude<UiToken, DesignUiToken>, Color>;
  env: Record<Exclude<EnvToken, CueToken>, Color>;
};

const SHADOW: Readonly<Record<ThemeKind, Color>> = { dark: '#00000099', light: '#0000001f' };
const HEX = /^#[0-9a-f]{6}$/i;
const WASH = '1a'; // 10 % alpha
const BORDER = '4d'; // 30 % alpha

/**
 * Fills D1's tokens from the theme's own: environment washes and borders are the tag's colour at 10 % and 30 %,
 * their text the theme's foreground (readable on a 10 % wash). Throws if an `env.<tag>` isn't '#rrggbb'.
 */
export function withInterimTokens(theme: LegacyTheme): ResolvedTheme {
  const copies = Object.fromEntries(
    Object.entries(COPIES).map(([token, from]) => [token, theme.tokens[from]]),
  ) as Record<keyof typeof COPIES, Color>;
  const cues = Object.fromEntries(
    EnvironmentTagSchema.options.flatMap((tag) => {
      const color = theme.env[tag];
      if (!HEX.test(color)) throw new Error(`${theme.id}: env.${tag} must be #rrggbb, not "${color}"`);
      return [
        [`${tag}-soft`, `${color}${WASH}`],
        [`${tag}-border`, `${color}${BORDER}`],
        [`${tag}-text`, theme.tokens.foreground],
      ];
    }),
  ) as Record<CueToken, Color>;
  return {
    ...theme,
    tokens: { ...theme.tokens, ...copies, shadow: SHADOW[theme.kind] },
    env: { ...theme.env, ...cues },
  };
}

/**
 * New ids whose palette arrives in D5: copies of their kind's Graphite twin, hidden from Settings, axe and the
 * gallery.
 */
export const PENDING_THEME_IDS: ReadonlySet<BuiltinThemeId> = new Set<BuiltinThemeId>([
  'indigo',
  'daylight',
  'glacier',
  'plum',
  'paper',
]);

/**
 * Built-ins still on withInterimTokens until D5 writes them on the ladder: they keep passing the theming spec's
 * validator rules, not yet the design language's (validate.ts).
 */
export const LEGACY_PALETTE_IDS: ReadonlySet<BuiltinThemeId> = new Set<BuiltinThemeId>([
  'hc-light',
  'hc-dark',
  'solarized-light',
  'solarized-dark',
  'nord',
  'dracula',
]);

/** The built-ins Settings, axe and the gallery show: every one but the pending ones, in BUILTIN_THEME_IDS order. */
export const READY_THEME_IDS: readonly BuiltinThemeId[] = BUILTIN_THEME_IDS.filter(
  (id) => !PENDING_THEME_IDS.has(id),
);

/** A pending id's stand-in: its Graphite twin under its own id and name. */
export function pendingCopy(twin: ResolvedTheme, id: BuiltinThemeId, name: string): ResolvedTheme {
  return { ...twin, id, name };
}
