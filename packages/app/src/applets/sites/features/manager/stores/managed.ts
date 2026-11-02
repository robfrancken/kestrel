import type { ManagedProgress, ManagedRuntime } from '@suite/contracts';
import { defineStore } from 'pinia';
import { shallowRef } from 'vue';

import type { FeatureContext } from '#app/shell/types';
import { manager, tryCore } from '../composables/context';
import { runtimeKey, runtimeName } from '../composables/runtimes';

// Managed runtimes (local sites Phase 3 plan §3.1): the panel's list, each install in flight from its
// sites.managed.progress events, the last failure of each, and the confirmation every download waits for. The
// confirmation names the size, the host and the licence; nothing downloads before the user says yes. A health rung's
// install (installPhp, installNode) goes through the same confirmation, then installs exactly the build it named
// (review of #331: never a second pick by the core); the site's ladder reads itself again once the install ends
// (`finished`).

/** What a confirmation starts: the install of this manifest build. */
export interface InstallAsk {
  runtime: ManagedRuntime;
  /** The panel opens on the install; false where the row that asked shows its progress (native services). */
  panel: boolean;
}

export const useManagedStore = defineStore('sites.manager.managed', () => {
  const open = shallowRef(false);
  const runtimes = shallowRef<ManagedRuntime[]>([]);
  const loaded = shallowRef(false);
  /** Each install in flight by `kind@version`: its last progress, or what it started with. */
  const progress = shallowRef<ReadonlyMap<string, ManagedProgress>>(new Map());
  /** Each runtime's last failed install, until it is tried again. */
  const failed = shallowRef<ReadonlyMap<string, ManagedProgress>>(new Map());
  const asking = shallowRef<InstallAsk | null>(null);
  /** The runtime being removed. */
  const removing = shallowRef<string | null>(null);
  /** Grows each time an install ends, whichever way: a site's ladder reads itself again. */
  const finished = shallowRef(0);

  const withEntry = <V>(map: ReadonlyMap<string, V>, key: string, value: V | null): Map<string, V> => {
    const next = new Map(map);
    if (value === null) next.delete(key);
    else next.set(key, value);
    return next;
  };

  async function load(): Promise<void> {
    const found = await tryCore('sites.runtimes.error.list', () => manager().core.sites.managed.list({}));
    if (found === undefined) return;
    runtimes.value = found;
    loaded.value = true;
  }

  function show(): void {
    open.value = true;
    void load();
  }

  /** Asks before downloading `version` of `kind`, as the manifest lists it. */
  async function ask(kind: ManagedRuntime['kind'], version: string, panel = true): Promise<void> {
    if (!runtimes.value.some((r) => r.kind === kind && r.version === version)) await load();
    const runtime = runtimes.value.find((r) => r.kind === kind && r.version === version);
    if (runtime) asking.value = { runtime, panel };
  }

  /** The user said yes: the install starts as the confirmation said, in the panel unless the asker shows it. */
  async function confirm(): Promise<void> {
    const asked = asking.value;
    asking.value = null;
    if (asked === null) return;
    const { runtime } = asked;
    const key = runtimeKey(runtime);
    failed.value = withEntry(failed.value, key, null);
    if (asked.panel) show();
    const started = await tryCore('sites.runtimes.error.install', () =>
      manager().core.sites.managed.install({ kind: runtime.kind, version: runtime.version }),
    );
    const installId = started?.installId;
    if (installId === undefined || progress.value.has(key)) return;
    progress.value = withEntry(progress.value, key, {
      installId,
      kind: runtime.kind,
      version: runtime.version,
      step: 'download',
      state: 'running',
      received: 0,
      total: runtime.size,
      problem: null,
      detail: null,
    });
  }

  async function cancel(runtime: ManagedRuntime): Promise<void> {
    const running = progress.value.get(runtimeKey(runtime));
    if (running === undefined) return;
    await tryCore('sites.runtimes.error.cancel', () =>
      manager().core.sites.managed.cancel({ installId: running.installId }),
    );
  }

  /** Deletes the download once the user confirms: sites set to it can't start until it is installed again. */
  async function remove(runtime: ManagedRuntime): Promise<void> {
    const key = runtimeKey(runtime);
    if (removing.value === key) return;
    // Set before the confirm: a second press while it is open does nothing.
    removing.value = key;
    try {
      const { dialogs, i18n } = manager();
      const name = runtimeName((k, params) => i18n.t(k, params), runtime);
      const confirmed = await dialogs.confirm({
        title: i18n.t('sites.runtimes.removeTitle', { name }),
        message: i18n.t('sites.runtimes.removeMessage', { name }),
        confirmLabel: i18n.t('sites.runtimes.removeConfirm'),
        destructive: true,
      });
      if (!confirmed) return;
      await tryCore('sites.runtimes.error.remove', () =>
        manager().core.sites.managed.remove({ kind: runtime.kind, version: runtime.version }),
      );
    } finally {
      removing.value = null;
    }
    await load();
  }

  function track(event: ManagedProgress): void {
    const key = runtimeKey(event);
    if (event.state === 'running') {
      progress.value = withEntry(progress.value, key, event);
      return;
    }
    progress.value = withEntry(progress.value, key, null);
    if (event.state === 'failed') failed.value = withEntry(failed.value, key, event);
    finished.value += 1;
    void load();
  }

  function listen(ctx: FeatureContext): () => void {
    return ctx.core.on('sites.managed.progress', track);
  }

  return {
    open,
    runtimes,
    loaded,
    progress,
    failed,
    asking,
    removing,
    finished,
    load,
    show,
    ask,
    confirm,
    cancel,
    remove,
    listen,
  };
});
