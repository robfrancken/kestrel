import {
  BUILTIN_THEME_IDS,
  RETIRED_THEME_IDS,
  type BuiltinThemeId,
  type ResolvedTheme,
} from '@suite/contracts';

import { dracula } from './dracula';
import { graphite } from './graphite';
import { graphiteLight } from './graphite-light';
import { hcDark } from './hc-dark';
import { hcLight } from './hc-light';
import { pendingCopy, withInterimTokens } from './interim';
import { nord } from './nord';
import { solarizedDark } from './solarized-dark';
import { solarizedLight } from './solarized-light';
import type { ValidateOptions } from './validate';

// The thirteen built-in themes (design-language design DL3), complete: every token of every group is set. Until
// design-language D2 and D5 they carry interim values (interim.ts).

const graphiteTheme = withInterimTokens(graphite);
const graphiteLightTheme = withInterimTokens(graphiteLight);

export const BUILTIN_THEMES: Readonly<Record<BuiltinThemeId, ResolvedTheme>> = {
  graphite: graphiteTheme,
  'graphite-light': graphiteLightTheme,
  indigo: pendingCopy(graphiteTheme, 'indigo', 'Indigo night'),
  daylight: pendingCopy(graphiteLightTheme, 'daylight', 'Daylight'),
  glacier: pendingCopy(graphiteTheme, 'glacier', 'Glacier'),
  plum: pendingCopy(graphiteTheme, 'plum', 'Plum'),
  paper: pendingCopy(graphiteLightTheme, 'paper', 'Paper'),
  'hc-light': withInterimTokens(hcLight),
  'hc-dark': withInterimTokens(hcDark),
  'solarized-light': withInterimTokens(solarizedLight),
  'solarized-dark': withInterimTokens(solarizedDark),
  nord: withInterimTokens(nord),
  dracula: withInterimTokens(dracula),
};

const HIGH_CONTRAST: ValidateOptions = { textRatio: 7, decorativeBorders: false };

/** How strictly each built-in is validated (theming design §4, §10): the high-contrast ones at 7:1 text, 3:1 borders. */
export const BUILTIN_VALIDATION: Readonly<Record<BuiltinThemeId, ValidateOptions>> = {
  graphite: {},
  'graphite-light': {},
  indigo: {},
  daylight: {},
  glacier: {},
  plum: {},
  paper: {},
  'hc-light': HIGH_CONTRAST,
  'hc-dark': HIGH_CONTRAST,
  'solarized-light': {},
  'solarized-dark': {},
  nord: {},
  dracula: {},
};

const IDS: ReadonlySet<string> = new Set(BUILTIN_THEME_IDS);

export function isBuiltinThemeId(id: string): id is BuiltinThemeId {
  return IDS.has(id);
}

/** A built-in by id; a retired id (`light`, `dark`) finds its Graphite twin. */
export function builtinTheme(id: string): ResolvedTheme | null {
  const current = Object.hasOwn(RETIRED_THEME_IDS, id)
    ? RETIRED_THEME_IDS[id as keyof typeof RETIRED_THEME_IDS]
    : id;
  return isBuiltinThemeId(current) ? BUILTIN_THEMES[current] : null;
}
