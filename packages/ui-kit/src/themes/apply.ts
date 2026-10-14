import { THEME_GROUPS, type ResolvedTheme, type ThemeGroup } from '@suite/contracts';

import { over, parseColor, toHex } from './color';

// Applying a theme (theming design §3): every token becomes a custom property on an element (the renderer's <html>,
// a gallery frame), with data-theme and the .dark class shadcn's dark variants key on. Takes the element as an
// argument, so loading this module in Node (the core) touches no DOM.

const GROUPS = Object.keys(THEME_GROUPS) as ThemeGroup[];

/** Every token of `theme` as `[--custom-property, value]`, through each group's prefix. */
export function themeVariables(theme: ResolvedTheme): [name: string, value: string][] {
  return GROUPS.flatMap((group) => {
    const { prefix, keys } = THEME_GROUPS[group];
    const values = theme[group] as Record<string, string>;
    return keys.map((key): [string, string] => [`${prefix}${key}`, values[key] ?? '']);
  });
}

/** Sets every token as an inline custom property, `data-theme` and `.dark`, replacing whatever was there. */
export function applyThemeToElement(root: HTMLElement, theme: ResolvedTheme): void {
  for (const [name, value] of themeVariables(theme)) root.style.setProperty(name, value);
  root.dataset['theme'] = theme.id;
  root.classList.toggle('dark', theme.kind === 'dark');
}

/**
 * The native window's background as '#rrggbb': the theme's frame (the `sidebar` token), the colour around the inset
 * panel, so a new window's first frame matches the title bar. A translucent one goes over white or black by kind.
 */
export function themeBackgroundHex(theme: ResolvedTheme): string {
  const canvas = theme.kind === 'dark' ? { r: 0, g: 0, b: 0, a: 1 } : { r: 1, g: 1, b: 1, a: 1 };
  return toHex(over(parseColor(theme.tokens.sidebar) ?? canvas, canvas));
}
