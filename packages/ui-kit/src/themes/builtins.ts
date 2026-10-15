import {
  BUILTIN_THEME_IDS,
  RETIRED_THEME_IDS,
  type BuiltinThemeId,
  type ResolvedTheme,
} from '@suite/contracts';

import { daylight } from './daylight';
import { dracula } from './dracula';
import { glacier } from './glacier';
import { graphite } from './graphite';
import { graphiteLight } from './graphite-light';
import { hcDark } from './hc-dark';
import { hcLight } from './hc-light';
import { indigo } from './indigo';
import { nord } from './nord';
import { paper } from './paper';
import { plum } from './plum';
import { solarizedDark } from './solarized-dark';
import { solarizedLight } from './solarized-light';
import type { ValidateOptions } from './validate';

// The thirteen built-in themes (design-language design DL3), each written on the ladder (ladder.ts), so every token of
// every group is set.

export const BUILTIN_THEMES: Readonly<Record<BuiltinThemeId, ResolvedTheme>> = {
  graphite,
  'graphite-light': graphiteLight,
  indigo,
  daylight,
  glacier,
  plum,
  paper,
  'hc-light': hcLight,
  'hc-dark': hcDark,
  'solarized-light': solarizedLight,
  'solarized-dark': solarizedDark,
  nord,
  dracula,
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
