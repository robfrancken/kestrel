import type { ManagedProgress, ManagedRuntime, SiteCheckAction } from '@suite/contracts';
import { defineStore } from 'pinia';
import { shallowRef } from 'vue';

import type { FeatureContext } from '#app/shell/types';
import { manager, tryCore } from '../composables/context';
import { runtimeKey } from '../composables/runtimes';
import { useHealthStore } from './health';

// Managed runtimes (local sites Phase 3 plan §3.1): the panel's list, each install in flight from its
// sites.managed.progress events, the last failure of each, and the confirmation every download waits for. The
// confirmation names the size, the host and the licence; nothing downloads before the user says yes. A health rung's
// install (installPhp, installNode) goes through the same confirmation, then sites.fixCheck, so the site's ladder
// reads itself again once the install ends (`finished`).

/** What a confirmation starts: a plain install, or a rung's fix that installs. */
export interface InstallAsk {
  runtime: ManagedRuntime;
  fix: { siteId: string; action: SiteCheckAction } | null;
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

  /** Asks before downloading `version` of `kind`, as the manifest lists it; a rung's fix passes its action. */
  async function ask(
    kind: ManagedRuntime['kind'],
    version: string,
    fix: InstallAsk['fix'] = null,
  ): Promise<void> {
    if (!runtimes.value.some((r) => r.kind === kind && r.version === version)) await load();
    const runtime = runtimes.value.find((r) => r.kind === kind && r.version === version);
    if (runtime) asking.value = { runtime, fix };
  }

  /** The user said yes: the panel opens on the install, which starts as the confirmation said. */
  async function confirm(): Promise<void> {
    const asked = asking.value;
    asking.value = null;
    if (asked === null) return;
    const { runtime, fix } = asked;
    const key = runtimeKey(runtime);
    failed.value = withEntry(failed.value, key, null);
    show();
    const started = fix
      ? await useHealthStore().fix(fix.siteId, fix.action)
      : await tryCore('sites.runtimes.error.install', () =>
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

  async function remove(runtime: ManagedRuntime): Promise<void> {
    removing.value = runtimeKey(runtime);
    await tryCore('sites.runtimes.error.remove', () =>
      manager().core.sites.managed.remove({ kind: runtime.kind, version: runtime.version }),
    );
    removing.value = null;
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
