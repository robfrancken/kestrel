import {
  DEFAULT_THEME_FOR_KIND,
  type BuiltinThemeId,
  type ConnectionConfig,
  type EnvironmentTag,
  type ResolvedTheme,
  type Settings,
  type ThemeId,
} from '@suite/contracts';
import { applyThemeToElement, BUILTIN_THEMES, builtinTheme, themeBackgroundHex } from '@suite/ui-kit/themes';
import { watchEffect, type Ref } from 'vue';

// Theme, density, shape, reduced motion and fonts from settings (WP 0.4 item 17; theming design §3; design-language
// design §2.3, §2.4), and the window accent from the active connection (item 9, SAFE-4): its color, else its
// environment's. Without one, the active Project environment's tag colours it (suite integration §5.1).

export interface ThemeResolver {
  /** A resolved theme, 'pending' while a custom theme loads (keep the current one, no toast), or null if unknown. */
  resolve(id: string): ResolvedTheme | 'pending' | null;
}

/** Built-in themes only; custom ones resolve through services/custom-themes.ts. */
export const builtinResolver: ThemeResolver = { resolve: (id) => builtinTheme(id) };

/** The first answer that isn't null, asking each resolver in turn. */
export function chainResolvers(...resolvers: ThemeResolver[]): ThemeResolver {
  return {
    resolve(id) {
      for (const resolver of resolvers) {
        const found = resolver.resolve(id);
        if (found !== null) return found;
      }
      return null;
    },
  };
}

const isDark = (settings: Settings, prefersDark: boolean): boolean =>
  settings['appearance.theme'] === 'dark' || (settings['appearance.theme'] === 'system' && prefersDark);

/** The theme the mode picks: `appearance.darkTheme` in dark mode (or system mode on a dark OS), else the light one. */
export function activeThemeId(settings: Settings, prefersDark: boolean): ThemeId {
  return isDark(settings, prefersDark) ? settings['appearance.darkTheme'] : settings['appearance.lightTheme'];
}

export interface ApplyThemeDeps {
  resolver: ThemeResolver;
  /** The active theme id is unknown (a removed custom theme): called once per id, `fallback` is applied instead. */
  onMissing(id: string, fallback: BuiltinThemeId): void;
  /** The native window's background, so new windows open without a flash; called when it changes. */
  setBackground(hex: string): void;
}

export function applyTheme(
  settings: Readonly<Ref<Settings>>,
  deps: ApplyThemeDeps,
  root: HTMLElement = document.documentElement,
): () => void {
  const media =
    typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  const reported = new Set<string>();
  let background: string | null = null;

  const applyColors = (s: Settings): void => {
    const prefersDark = media?.matches ?? false;
    const id = activeThemeId(s, prefersDark);
    const resolved = deps.resolver.resolve(id);
    if (resolved === 'pending') return;
    let theme = resolved;
    if (theme === null) {
      const fallback = DEFAULT_THEME_FOR_KIND[isDark(s, prefersDark) ? 'dark' : 'light'];
      theme = BUILTIN_THEMES[fallback];
      if (!reported.has(id)) {
        reported.add(id);
        deps.onMissing(id, fallback);
      }
    }
    applyThemeToElement(root, theme);
    const hex = themeBackgroundHex(theme);
    if (hex !== background) {
      background = hex;
      deps.setBackground(hex);
    }
  };

  const apply = (): void => {
    const s = settings.value;
    applyColors(s);
    root.dataset['density'] = s['appearance.density'];
    root.dataset['shape'] = s['appearance.shape'];
    root.toggleAttribute('data-reduced-motion', s['appearance.reducedMotion']);
    root.style.setProperty('--suite-ui-font-size', `${s['appearance.uiFontSize']}px`);
    root.style.setProperty('--suite-grid-font-size', `${s['grid.fontSize']}px`);
    root.style.setProperty('--suite-editor-font-size', `${s['editor.fontSize']}px`);
    if (s['grid.fontFamily']) root.style.setProperty('--suite-grid-font-family', s['grid.fontFamily']);
    else root.style.removeProperty('--suite-grid-font-family');
    if (s['editor.fontFamily']) root.style.setProperty('--suite-editor-font-family', s['editor.fontFamily']);
    else root.style.removeProperty('--suite-editor-font-family');
  };
  const stop = watchEffect(apply);
  media?.addEventListener('change', apply);
  return () => {
    stop();
    media?.removeEventListener('change', apply);
  };
}

/**
 * What colours the window: the active connection wins (a safety cue), else the active Project environment's tag.
 */
export function accentSource(
  connection: Pick<ConnectionConfig, 'color' | 'environment'> | null,
  environmentTag: EnvironmentTag | null,
): Pick<ConnectionConfig, 'color' | 'environment'> | null {
  if (connection) return connection;
  return environmentTag === null ? null : { color: null, environment: environmentTag };
}

/** The accent for a connection: its own color, else its environment token; null without a connection. */
export function accentFor(connection: Pick<ConnectionConfig, 'color' | 'environment'> | null): string | null {
  if (!connection) return null;
  return connection.color ?? `var(--env-${connection.environment})`;
}

/** Keeps `--accent-window` and the native frame tint in step with the active connection. */
export function applyAccent(
  active: Readonly<Ref<Pick<ConnectionConfig, 'color' | 'environment'> | null>>,
  setNativeAccent: (color: string | null) => void,
  root: HTMLElement = document.documentElement,
): () => void {
  return watchEffect(() => {
    const accent = accentFor(active.value);
    if (accent === null) root.style.removeProperty('--accent-window');
    else root.style.setProperty('--accent-window', accent);
    // The native frame needs a concrete color, not a CSS variable.
    setNativeAccent(
      active.value
        ? (active.value.color ??
            getComputedStyle(root).getPropertyValue(`--env-${active.value.environment}`).trim()) ||
            null
        : null,
    );
  });
}
