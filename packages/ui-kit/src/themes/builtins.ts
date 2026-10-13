import { BUILTIN_THEME_IDS, type BuiltinThemeId, type ResolvedTheme } from '@suite/contracts';

import { dark } from './dark';
import { dracula } from './dracula';
import { hcDark } from './hc-dark';
import { hcLight } from './hc-light';
import { light } from './light';
import { nord } from './nord';
import { solarizedDark } from './solarized-dark';
import { solarizedLight } from './solarized-light';

// The eight built-in themes (theming design §2 TH2), complete: every token of every group is set.

export const BUILTIN_THEMES: Readonly<Record<BuiltinThemeId, ResolvedTheme>> = {
  light,
  dark,
  'hc-light': hcLight,
  'hc-dark': hcDark,
  'solarized-light': solarizedLight,
  'solarized-dark': solarizedDark,
  nord,
  dracula,
};

const IDS: ReadonlySet<string> = new Set(BUILTIN_THEME_IDS);

export function isBuiltinThemeId(id: string): id is BuiltinThemeId {
  return IDS.has(id);
}

export function builtinTheme(id: string): ResolvedTheme | null {
  return isBuiltinThemeId(id) ? BUILTIN_THEMES[id] : null;
}
