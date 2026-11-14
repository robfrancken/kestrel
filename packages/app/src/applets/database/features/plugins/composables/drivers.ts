import {
  toSuiteError,
  type InstalledPlugin,
  type PluginIndex,
  type PluginProgress,
  type SuiteError,
} from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';
import { computed, ref, shallowRef } from 'vue';

import { driverRows } from './catalog';

// The Drivers page's data (WP 5.2 plan §3.9): the installed drivers, then the registry's list, and each install's
// progress. Only this page calls plugins.index: `stale` when it opens, `always` for Check now (PLUG-1).

export type Refresh = 'stale' | 'always';

export function useDrivers(core: CoreClient) {
  const installed = shallowRef<InstalledPlugin[]>([]);
  const index = shallowRef<PluginIndex | null>(null);
  /** Each install this page started or heard of, by installId, in the order they began. */
  const progress = shallowRef<PluginProgress[]>([]);
  const error = shallowRef<SuiteError | null>(null);
  const checking = ref(false);

  const rows = computed(() => driverRows(installed.value, index.value?.plugins ?? []));

  async function reloadInstalled(): Promise<void> {
    installed.value = await core.plugins.installed({});
  }

  /**
   * The installed drivers, then the list: installed drivers show even when the registry can't be reached. Then the
   * installed drivers again, since the core works out each one's update against the list it holds, which Check now
   * has just replaced: a version listed since shows as an update at once (PLUG-4).
   */
  async function load(refresh: Refresh): Promise<void> {
    checking.value = true;
    try {
      await reloadInstalled();
      index.value = await core.plugins.index({ refresh });
      await reloadInstalled();
      error.value = null;
    } catch (cause) {
      error.value = toSuiteError(cause);
    } finally {
      checking.value = false;
    }
  }

  /** Records an install's state; the first report of an install adds its row. */
  function track(report: PluginProgress): void {
    const known = progress.value.some((p) => p.installId === report.installId);
    progress.value = known
      ? progress.value.map((p) => (p.installId === report.installId ? report : p))
      : [...progress.value, report];
  }

  /** An install that has just started: its row shows before the core's first report. */
  function started(report: PluginProgress): void {
    if (!progress.value.some((p) => p.installId === report.installId)) track(report);
  }

  /** Follows plugins.changed and plugins.progress; returns the unsubscribe function. */
  function listen(): () => void {
    const offChanged = core.on('plugins.changed', () => void reloadInstalled().catch(() => undefined));
    const offProgress = core.on('plugins.progress', track);
    return () => {
      offChanged();
      offProgress();
    };
  }

  return { installed, index, progress, error, checking, rows, load, reloadInstalled, started, listen };
}

export type Drivers = ReturnType<typeof useDrivers>;
