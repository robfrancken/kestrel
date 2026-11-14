import { toSuiteError, type ServiceEnvLine, type ServiceKind, type SiteServices } from '@suite/contracts';
import { defineStore } from 'pinia';
import { shallowRef } from 'vue';

import { manager, tryCore } from '../composables/context';
import { exposedPorts, isUp, needsLanConfirm, startable } from '../composables/services';

// The shown site's services (local sites design §8, plan §3.4): read when the Services tab opens, after each action, and
// every 5 s while it shows. A missing container runtime is a state in the answer, never an error. Where this Compose
// can't keep published ports on loopback, a start waits for the user's yes (allowLan) after seeing which ports other
// computers could reach. A service's logs are one read, kept only while shown: container output never goes to disk.

const POLL_MS = 5_000;

export interface LanConfirm {
  /** The services the start names; undefined: Start all. */
  names: string[] | undefined;
  ports: ReturnType<typeof exposedPorts>;
}

export const useServicesStore = defineStore('sites.manager.services', () => {
  const siteId = shallowRef<string | null>(null);
  const services = shallowRef<SiteServices | null>(null);
  const busy = shallowRef(false);
  const log = shallowRef<{ service: string; lines: string[]; truncated: boolean } | null>(null);
  const lanConfirm = shallowRef<LanConfirm | null>(null);
  let timer: ReturnType<typeof setInterval> | null = null;

  const core = () => manager().core.sites.services;

  /** Takes an answer only while it is still for the shown site. */
  function take(id: string, answer: SiteServices | undefined): void {
    if (answer !== undefined && siteId.value === id) services.value = answer;
  }

  async function refresh(): Promise<void> {
    const id = siteId.value;
    if (id !== null)
      take(
        id,
        await core()
          .list({ siteId: id })
          .catch(() => undefined),
      );
  }

  /** The Services tab shows this site: read now, then every 5 s while the window is visible. */
  async function show(id: string): Promise<void> {
    if (siteId.value === id) return;
    hide();
    siteId.value = id;
    take(id, await tryCore('sites.error.services', () => core().list({ siteId: id })));
    timer = setInterval(() => {
      if (document.visibilityState === 'visible') void refresh();
    }, POLL_MS);
  }

  function hide(): void {
    if (timer !== null) clearInterval(timer);
    timer = null;
    siteId.value = null;
    services.value = null;
    log.value = null;
    lanConfirm.value = null;
  }

  async function run(names: string[] | undefined, allowLan: boolean): Promise<void> {
    const id = siteId.value;
    if (id === null) return;
    busy.value = true;
    let lan = false;
    const answer = await tryCore('sites.error.services', async () => {
      try {
        return await core().start({
          siteId: id,
          ...(names ? { services: names } : {}),
          ...(allowLan ? { allowLan: true as const } : {}),
        });
      } catch (error) {
        // This Compose turned out unable to keep the ports on loopback: ask, as below.
        if (toSuiteError(error).data?.['reason'] !== 'lanPorts') throw error;
        lan = true;
        return undefined;
      }
    });
    busy.value = false;
    take(id, answer);
    if (!lan) return;
    await refresh();
    const current = services.value;
    if (current) lanConfirm.value = { names, ports: exposedPorts(current, names ?? startable(current)) };
  }

  /** Starts the services named, else the wanted ones; asks first when other computers could reach their ports. */
  async function start(names?: string[]): Promise<void> {
    const current = services.value;
    if (current === null) return;
    if (needsLanConfirm(current, names ?? startable(current))) {
      lanConfirm.value = { names, ports: exposedPorts(current, names ?? startable(current)) };
      return;
    }
    await run(names, false);
  }

  /** The user saw the ports and said yes. */
  async function confirmLan(): Promise<void> {
    const pending = lanConfirm.value;
    lanConfirm.value = null;
    if (pending) await run(pending.names, true);
  }

  async function stop(names?: string[]): Promise<void> {
    const id = siteId.value;
    if (id === null) return;
    busy.value = true;
    take(
      id,
      await tryCore('sites.error.services', () =>
        core().stop({ siteId: id, ...(names ? { services: names } : {}) }),
      ),
    );
    busy.value = false;
  }

  async function toggle(name: string): Promise<void> {
    const service = services.value?.services.find((each) => each.name === name);
    if (service) await (isUp(service) ? stop([name]) : start([name]));
  }

  async function readLogs(name: string): Promise<void> {
    const id = siteId.value;
    if (id === null) return;
    const read = await tryCore('sites.error.serviceLogs', () => core().logs({ siteId: id, service: name }));
    if (read !== undefined && siteId.value === id) log.value = { service: name, ...read };
  }

  /** {brand}'s own compose file with these kinds; resolves the .env lines to show, or null after a failure. */
  async function add(kinds: ServiceKind[]): Promise<ServiceEnvLine[] | null> {
    const id = siteId.value;
    if (id === null) return null;
    busy.value = true;
    const answer = await tryCore('sites.error.addServices', () => core().add({ siteId: id, kinds }));
    busy.value = false;
    if (answer === undefined) return null;
    take(id, answer.services);
    return answer.env;
  }

  return {
    siteId,
    services,
    busy,
    log,
    lanConfirm,
    show,
    hide,
    refresh,
    start,
    confirmLan,
    stop,
    toggle,
    readLogs,
    add,
  };
});
