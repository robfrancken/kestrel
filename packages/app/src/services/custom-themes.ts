import {
  CUSTOM_THEME_PREFIX,
  isSuiteError,
  type CoreEvents,
  type ResolvedTheme,
  type ThemeId,
} from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';
import { shallowRef } from 'vue';

import type { ThemeResolver } from './theme';

// Custom themes in the renderer (theming design §5): a `custom:*` id resolves through themes.get, cached, and the
// cache follows themes.changed, so editing the theme file restyles the window live. The cache is reactive: the
// theme effect that reads it re-applies when an entry arrives or changes.

export interface CustomThemes {
  /** custom:* → the cached theme, 'pending' while it loads, null when the core has no such theme. */
  resolver: ThemeResolver;
  /** Fetches every theme seen so far again (after the core reconnects). */
  refresh(): Promise<void>;
  dispose(): void;
}

export function createCustomThemes(core: CoreClient): CustomThemes {
  /** null: the core has no such theme. Replaced as a whole on every change, so readers are notified. */
  const cache = shallowRef<ReadonlyMap<string, ResolvedTheme | null>>(new Map());
  const loading = new Set<string>();
  let disposed = false;

  const put = (id: string, theme: ResolvedTheme | null): void => {
    if (disposed) return;
    cache.value = new Map(cache.value).set(id, theme);
  };

  /**
   * NOT_FOUND (or an id the core refuses) means the theme is gone. Any other error keeps a theme already in use, so
   * one failed read doesn't restyle the window; with nothing cached it falls back too, rather than waiting forever.
   */
  const load = async (id: string): Promise<void> => {
    if (loading.has(id)) return;
    loading.add(id);
    try {
      const { theme } = await core.themes.get({ id: id as ThemeId });
      put(id, theme);
    } catch (error) {
      const gone = isSuiteError(error) && (error.code === 'NOT_FOUND' || error.code === 'INVALID_INPUT');
      if (gone || !cache.value.has(id)) put(id, null);
    } finally {
      loading.delete(id);
    }
  };

  const onChanged = ({ id, reason }: CoreEvents['themes.changed']): void => {
    if (!cache.value.has(id)) return;
    if (reason === 'removed') put(id, null);
    else void load(id);
  };
  const off = core.on('themes.changed', onChanged);

  return {
    resolver: {
      resolve(id) {
        if (!id.startsWith(CUSTOM_THEME_PREFIX)) return null;
        const cached = cache.value.get(id);
        if (cached !== undefined) return cached;
        void load(id);
        return 'pending';
      },
    },
    async refresh() {
      await Promise.all([...cache.value.keys()].map(load));
    },
    dispose() {
      disposed = true;
      off();
    },
  };
}
