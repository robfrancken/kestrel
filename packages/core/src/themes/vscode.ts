import {
  DEFAULT_THEME_FOR_KIND,
  ThemeKindSchema,
  type BuiltinThemeId,
  type ThemeFile,
  type ThemeGroup,
  type ThemeKind,
} from '@suite/contracts';
import { contrastRatio, parseColor } from '@suite/ui-kit/themes';

import { VSCODE_COLOR_MAP, VSCODE_SCOPE_MAP } from './vscode-map';

// Theming design §5, §10: converting a VS Code colour theme to a {brand} theme file. Only the mapped colours are
// taken; everything else comes from the base, and environment colours always do (they are never set here).

export interface VsCodeTheme {
  name?: string;
  type?: 'light' | 'dark' | 'hc' | 'hcLight';
  colors?: Record<string, string>;
  tokenColors?: { scope?: string | string[]; settings?: { foreground?: string } }[];
  include?: string;
}

type VsCodeType = NonNullable<VsCodeTheme['type']>;

const KIND_OF: Readonly<Record<VsCodeType, ThemeKind>> = {
  light: 'light',
  hcLight: 'light',
  dark: 'dark',
  hc: 'dark',
};
const BASE_OF: Readonly<Record<VsCodeType, BuiltinThemeId>> = {
  light: 'light',
  dark: 'dark',
  hc: 'hc-dark',
  hcLight: 'hc-light',
};

const NAME_MAX = 64;
const WHITE = { r: 1, g: 1, b: 1, a: 1 };
const BLACK = { r: 0, g: 0, b: 0, a: 1 };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** `#rgb` → `#rrggbb`, `#rgba` → `#rrggbbaa`, `#rrggbb(aa)` kept; lower case. Anything else → null. */
export function normalizeVsCodeColor(value: string): string | null {
  const hex = value.trim().toLowerCase();
  if (/^#(?:[0-9a-f]{3}|[0-9a-f]{4})$/.test(hex)) {
    return `#${[...hex.slice(1)].map((digit) => digit + digit).join('')}`;
  }
  return /^#(?:[0-9a-f]{6}|[0-9a-f]{8})$/.test(hex) ? hex : null;
}

/** A value already in the {brand} theme format (`version: 1` and a kind), rather than a VS Code theme. */
export function isNativeThemeFile(value: unknown): boolean {
  return isRecord(value) && value['version'] === 1 && ThemeKindSchema.safeParse(value['kind']).success;
}

/** `over` laid on the theme it includes: its colours win, and its token rules come after (so they win too). */
export function mergeVsCodeThemes(included: VsCodeTheme, over: VsCodeTheme): VsCodeTheme {
  const merged: VsCodeTheme = {
    ...included,
    ...over,
    colors: { ...included.colors, ...over.colors },
    tokenColors: [...(included.tokenColors ?? []), ...(over.tokenColors ?? [])],
  };
  delete merged.include;
  return merged;
}

/** The scope selectors of a rule: a string, a comma list or an array. Descendant selectors (with spaces) are left out. */
function selectors(scope: unknown): string[] {
  const list = typeof scope === 'string' ? scope.split(',') : Array.isArray(scope) ? scope : [];
  return list
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim())
    .filter((item) => item !== '' && !/\s/.test(item));
}

/** A selector colours `target` when it is the target or a dotted parent of it (`constant` → `constant.numeric`). */
const covers = (selector: string, target: string): boolean =>
  target === selector || target.startsWith(`${selector}.`);

/** The colour TextMate would give `target`: the most specific matching selector wins, then the last rule. */
function scopeColor(rules: readonly unknown[], target: string): string | null {
  let best: { specificity: number; color: string } | null = null;
  for (const rule of rules) {
    if (!isRecord(rule) || !isRecord(rule['settings'])) continue;
    const color = rule['settings']['foreground'];
    if (typeof color !== 'string') continue;
    for (const selector of selectors(rule['scope'])) {
      if (!covers(selector, target)) continue;
      const specificity = selector.split('.').length;
      if (best === null || specificity >= best.specificity) best = { specificity, color };
    }
  }
  return best?.color ?? null;
}

/** Light or dark by which of white or black text reads better on the background; dark when there is none. */
function guessKind(background: unknown): ThemeKind {
  const color = typeof background === 'string' ? parseColor(normalizeVsCodeColor(background) ?? '') : null;
  if (color === null) return 'dark';
  return contrastRatio(BLACK, color) > contrastRatio(WHITE, color) ? 'light' : 'dark';
}

/**
 * Converts a VS Code theme (its `include` already merged) to a {brand} theme file. `type` picks the kind and the base
 * (hc → High contrast dark, hcLight → High contrast light); without one, the editor background decides. Colours that
 * aren't hex pass through as they are, so the validator reports them and the base's are used.
 */
export function convertVsCodeTheme(theme: VsCodeTheme, fallbackName: string): ThemeFile {
  const colors: Record<string, unknown> = isRecord(theme.colors) ? theme.colors : {};
  const rules: readonly unknown[] = Array.isArray(theme.tokenColors) ? theme.tokenColors : [];
  const own = (key: string): unknown => (Object.hasOwn(colors, key) ? colors[key] : undefined);
  const type = typeof theme.type === 'string' && Object.hasOwn(KIND_OF, theme.type) ? theme.type : null;
  const kind = type === null ? guessKind(own('editor.background')) : KIND_OF[type];

  const groups: Record<Exclude<ThemeGroup, 'env'>, Record<string, string>> = {
    tokens: {},
    editor: {},
    grid: {},
  };
  const set = (target: string, value: string) => {
    const [group, token] = target.split('.', 2) as [Exclude<ThemeGroup, 'env'>, string];
    groups[group][token] = normalizeVsCodeColor(value) ?? value;
  };
  for (const [token, scopes] of Object.entries(VSCODE_SCOPE_MAP)) {
    const color = scopes.map((scope) => scopeColor(rules, scope)).find((found) => found !== null);
    if (color != null) set(`editor.${token}`, color);
  }
  // UI colours win over scopes: `editorError.foreground` is what VS Code draws error squiggles with.
  for (const [key, target] of Object.entries(VSCODE_COLOR_MAP)) {
    const value = own(key);
    if (typeof value === 'string') set(target, value);
  }

  const name = (typeof theme.name === 'string' ? theme.name.trim() : '') || fallbackName;
  const file: ThemeFile = {
    version: 1,
    name: name.slice(0, NAME_MAX),
    kind,
    extends: type === null ? DEFAULT_THEME_FOR_KIND[kind] : BASE_OF[type],
    tokens: groups.tokens,
  };
  if (Object.keys(groups.editor).length > 0) file.editor = groups.editor;
  if (Object.keys(groups.grid).length > 0) file.grid = groups.grid;
  return file;
}
