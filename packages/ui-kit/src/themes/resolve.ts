import {
  DEFAULT_THEME_FOR_KIND,
  THEME_GROUPS,
  type ResolvedTheme,
  type Theme,
  type ThemeFile,
  type ThemeGroup,
  type ThemeId,
} from '@suite/contracts';

import { BUILTIN_THEMES, builtinTheme } from './builtins';

// Filling a theme from its base (theming design §5): a custom theme sets some tokens and inherits the rest.

const GROUPS = Object.keys(THEME_GROUPS) as ThemeGroup[];

/** Fills every group of `theme` from `base`; keys outside the token lists are dropped (the validator reports them). */
export function resolveTheme(
  theme: Theme | (ThemeFile & { id: ThemeId }),
  base: ResolvedTheme,
): ResolvedTheme {
  const groups = Object.fromEntries(
    GROUPS.map((group) => {
      const own: Partial<Record<string, string>> = theme[group] ?? {};
      const inherited = base[group] as Record<string, string>;
      const values = THEME_GROUPS[group].keys.map((key) => {
        const value = Object.hasOwn(own, key) ? own[key] : undefined;
        return [key, value ?? inherited[key]];
      });
      return [group, Object.fromEntries(values)];
    }),
  ) as Pick<ResolvedTheme, ThemeGroup>;
  return { id: theme.id, name: theme.name, kind: theme.kind, ...groups };
}

/** `extends` if it is a built-in id, else DEFAULT_THEME_FOR_KIND[kind]. */
export function baseFor(file: Pick<ThemeFile, 'extends' | 'kind'>): ResolvedTheme {
  return (
    (file.extends === undefined ? null : builtinTheme(file.extends)) ??
    BUILTIN_THEMES[DEFAULT_THEME_FOR_KIND[file.kind]]
  );
}
