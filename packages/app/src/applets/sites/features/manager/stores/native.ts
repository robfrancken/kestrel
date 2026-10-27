import type { NativeService } from '@suite/contracts';
import { defineStore } from 'pinia';
import { shallowRef, watch } from 'vue';

import type { FeatureContext } from '#app/shell/types';
import { manager, tryCore } from '../composables/context';
import { buildOf } from '../composables/native';
import { useManagedStore } from './managed';
import { useServicesStore } from './services';

// Native services (local sites Phase 3 plan §3.3): the panel's instances, kept current by sites.native.changed and by
// each managed install that ends, the one log shown, and the instance being removed. Install goes through the runtimes'
// confirmation, which names the size, host and licence; deleting an instance's data sends the id the user typed.

export interface NativeLog {
  id: string;
  lines: string[];
  truncated: boolean;
}

const LOG_TAIL = 200;

export const useNativeStore = defineStore('sites.manager.native', () => {
  const open = shallowRef(false);
  const services = shallowRef<NativeService[]>([]);
  const loaded = shallowRef(false);
  /** The instances with a start, stop or remove in flight. */
  const busy = shallowRef<ReadonlySet<string>>(new Set());
  const log = shallowRef<NativeLog | null>(null);
  /** The instance the Remove dialog asks about. */
  const removing = shallowRef<NativeService | null>(null);

  const core = () => manager().core.sites.native;

  async function load(): Promise<void> {
    const found = await tryCore('sites.native.error.list', () => core().list({}));
    if (found === undefined) return;
    services.value = found;
    loaded.value = true;
  }

  function show(): void {
    open.value = true;
    void load();
  }

  const put = (service: NativeService): void => {
    services.value = services.value.map((each) => (each.id === service.id ? service : each));
  };

  async function during(id: string, run: () => Promise<void>): Promise<void> {
    busy.value = new Set([...busy.value, id]);
    try {
      await run();
    } finally {
      busy.value = new Set([...busy.value].filter((each) => each !== id));
    }
  }

  const start = (id: string) =>
    during(id, async () => {
      const started = await tryCore('sites.native.error.start', () => core().start({ id }));
      if (started !== undefined) put(started);
    });

  const stop = (id: string) =>
    during(id, async () => {
      const stopped = await tryCore('sites.native.error.stop', () => core().stop({ id }));
      if (stopped !== undefined) put(stopped);
    });

  async function readLogs(id: string): Promise<void> {
    const read = await tryCore('sites.native.error.logs', () => core().logs({ id, tail: LOG_TAIL }));
    if (read !== undefined) log.value = { id, ...read };
  }

  /** Asks before downloading the newest build of the instance's line, as the runtimes panel does; its row shows it. */
  async function install(service: NativeService): Promise<void> {
    const managed = useManagedStore();
    if (buildOf(managed.runtimes, service) === null) await managed.load();
    const build = buildOf(managed.runtimes, service);
    if (build !== null) await managed.ask(build.kind, build.version, false);
  }

  /** Removes the asked instance: `data` deletes its folder too, with the id the user typed. */
  async function remove(data: boolean, typed: string): Promise<void> {
    const service = removing.value;
    if (service === null) return;
    const { id } = service;
    await during(id, async () => {
      const done = await tryCore('sites.native.error.remove', () =>
        core().remove(data ? { id, data: true, typed } : { id, data: false }),
      );
      if (done === undefined) return;
      removing.value = null;
      if (log.value?.id === id) log.value = null;
      await load();
    });
  }

  function listen(ctx: FeatureContext): () => void {
    const refresh = (): void => {
      if (loaded.value) void load();
    };
    const servicesStore = useServicesStore();
    const stopEvents = ctx.core.on('sites.native.changed', () => {
      refresh();
      // A site's Services tab lists the instances it uses, with their states.
      if (servicesStore.siteId !== null) void servicesStore.refresh();
    });
    // An install ending turns an instance from not installed to stopped.
    const stopWatch = watch(() => useManagedStore().finished, refresh);
    return () => {
      stopEvents();
      stopWatch();
    };
  }

  return {
    open,
    services,
    loaded,
    busy,
    log,
    removing,
    load,
    show,
    start,
    stop,
    readLogs,
    install,
    remove,
    listen,
  };
});
