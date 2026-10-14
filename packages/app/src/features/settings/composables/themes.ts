import type { ResolvedTheme, ThemeId, ThemeKind, ThemeProblem } from '@suite/contracts';
import { BUILTIN_THEMES, READY_THEME_IDS } from '@suite/ui-kit/themes';
import { computed, type ComputedRef } from 'vue';

// The themes Settings offers as cards (theming design §3): the built-ins here, except the five whose palettes arrive
// with design-language D5; theming T3 adds custom themes.

export interface ThemeOption {
  id: ThemeId;
  theme: ResolvedTheme;
  source: 'builtin' | 'custom';
  problems: ThemeProblem[];
}

/** Built-ins pass the validator by test (builtins.test.ts), so they carry no problems. */
const BUILTIN_OPTIONS: readonly ThemeOption[] = READY_THEME_IDS.map((id) => ({
  id,
  theme: BUILTIN_THEMES[id],
  source: 'builtin',
  problems: [],
}));

export function useThemeOptions(): Record<ThemeKind, ComputedRef<ThemeOption[]>> {
  const ofKind = (kind: ThemeKind) =>
    computed(() => BUILTIN_OPTIONS.filter((option) => option.theme.kind === kind));
  return { light: ofKind('light'), dark: ofKind('dark') };
}
