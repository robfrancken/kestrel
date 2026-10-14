import {
  BUILTIN_THEME_IDS,
  type ResolvedTheme,
  type ThemeId,
  type ThemeKind,
  type ThemeProblem,
} from '@suite/contracts';
import { BUILTIN_THEMES } from '@suite/ui-kit/themes';
import { computed, onScopeDispose, shallowRef, type ComputedRef } from 'vue';

import { useShell } from '../../../shell/use-shell';

// The themes Settings offers as cards (theming design §3, §5): the thirteen built-ins (design-language design DL3), then
// the custom themes the core lists, each with its resolved colours and problems. The list is read again whenever a
// theme file changes.

export interface ThemeOption {
  id: ThemeId;
  theme: ResolvedTheme;
  source: 'builtin' | 'custom';
  problems: ThemeProblem[];
}

/** Built-ins pass the validator by test (builtins.test.ts), so they carry no problems. */
const BUILTIN_OPTIONS: readonly ThemeOption[] = BUILTIN_THEME_IDS.map((id) => ({
  id,
  theme: BUILTIN_THEMES[id],
  source: 'builtin',
  problems: [],
}));

/** A theme's name as Settings shows it: a built-in's translated name, else its own. */
export function themeDisplayName(
  theme: ResolvedTheme,
  i18n: { te(key: string): boolean; t(key: string): string },
): string {
  const key = `settings.themes.name.${theme.id}`;
  return i18n.te(key) ? i18n.t(key) : theme.name;
}

export function useThemeOptions(): Record<ThemeKind, ComputedRef<ThemeOption[]>> {
  const { core } = useShell();
  const custom = shallowRef<ThemeOption[]>([]);
  let generation = 0;

  /** Custom themes in the core's order (by name); one that vanished between list and get is left out. */
  async function load(): Promise<void> {
    const mine = ++generation;
    const summaries = (await core.themes.list()).filter((summary) => summary.source === 'custom');
    const options = await Promise.all(
      summaries.map(async (summary): Promise<ThemeOption | null> => {
        try {
          const { theme, problems } = await core.themes.get({ id: summary.id });
          return { id: summary.id, theme, source: 'custom', problems };
        } catch {
          return null;
        }
      }),
    );
    if (mine === generation) custom.value = options.filter((option) => option !== null);
  }

  const reload = (): void => void load().catch(() => undefined);
  onScopeDispose(core.on('themes.changed', reload));
  reload();

  const ofKind = (kind: ThemeKind) =>
    computed(() => [...BUILTIN_OPTIONS, ...custom.value].filter((option) => option.theme.kind === kind));
  return { light: ofKind('light'), dark: ofKind('dark') };
}
