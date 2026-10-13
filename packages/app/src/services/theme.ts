import type { ConnectionConfig, EnvironmentTag, Settings } from '@suite/contracts';
import { watchEffect, type Ref } from 'vue';

// Theme, density and fonts from settings (WP 0.4 item 17), and the window accent from the active connection
// (item 9, SAFE-4): its color, else its environment's. Without one, the active Project environment's tag colours it
// (suite integration §5.1).

export function applyTheme(
  settings: Readonly<Ref<Settings>>,
  root: HTMLElement = document.documentElement,
): () => void {
  const media =
    typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  const apply = (): void => {
    const s = settings.value;
    const dark =
      s['appearance.theme'] === 'dark' || (s['appearance.theme'] === 'system' && (media?.matches ?? false));
    root.classList.toggle('dark', dark);
    root.dataset['density'] = s['appearance.density'];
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
