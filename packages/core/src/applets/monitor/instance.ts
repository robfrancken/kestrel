import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import { brand } from '@suite/brand';
import { formatDeepLink } from '@suite/contracts';
import type { OriginPort } from '@suite/rpc';
import { v7 as uuidv7 } from 'uuid';

import { createEolFeed, readEol } from '#core/eol';
import { logPipeline } from '#core/logs';
import { runtimeInternals } from '#core/runtime/internals';
import { onLifecycle } from '#core/runtime/lifecycle';
import { serverChanges } from '#core/servers/changes';
import { resolveServerApps } from '#core/servers/server-apps';
import type { CoreServices } from '#core/services';
import { monitorApi, type MonitorApi } from './api';
import { monitorRemote, setMonitorRemote } from './parts';
import { expectedPorts, privateRules, projectRoot } from './projects';
import { readHardening } from './remote/hardening';
import { createMonitorRemote } from './remote/remote';
import { createMonitorService } from './service';
import { createVulnsFor } from './vulns/instance';
import type { VulnsService } from './vulns/service';

// The monitor service of a core (monitor applet design §4.1): created by its first monitor.* call, as the other
// applets' are (spec 01 §3.1), and closed with the core. Its checks nobody started run under an origin with no window,
// which the prompt manager answers at once with the error the prompt stood for.

const instances = new WeakMap<CoreServices, MonitorApi>();
const vulnsOf = new WeakMap<CoreServices, VulnsService>();

// WP 16.3: the remote reads, registered when the applet's module loads, at the core's start (a test sets its fake).
setMonitorRemote(createMonitorRemote());

export function monitorService(core: CoreServices): MonitorApi {
  const existing = instances.get(core);
  if (existing) return existing;
  const internals = runtimeInternals(core);
  const background: OriginPort = { id: `monitor:${uuidv7()}`, windowId: null };
  const endPrompts = internals.prompts.withoutPrompts(background);
  // The vulnerability service is built on this one's Servers, and serves its scans: bound once both exist.
  let vulns: VulnsService | null = null;
  const bound = (): VulnsService => vulns!;
  const service = createMonitorService({
    store: core.store,
    events: core.events,
    logger: core.logger,
    dataDir: core.paths.dataDir,
    openSession: (serverId, origin, signal) => internals.servers.open(serverId, origin, signal, 'monitor'),
    notify: (input) => void internals.notifications.post(input),
    link: (commandId, payload) => {
      try {
        return formatDeepLink({ commandId, payload }, brand.executableName);
      } catch {
        return null;
      }
    },
    parts: () => ({ remote: monitorRemote(), pipeline: logPipeline }),
    readHardening,
    expectedPorts: (serverId) => expectedPorts(core.store, serverId),
    eol: {
      read: readEol,
      feed: createEolFeed({
        dir: path.join(core.paths.dataDir, 'eol'),
        gate: internals.egress,
        enabled: () => core.store.settings.get()['monitor.endOfLifeData'],
        now: () => Date.now(),
      }),
    },
    apps: (serverId) => resolveServerApps(core, serverId),
    projectRoot: (projectId) => projectRoot(core.store, projectId),
    privateRules: (target) => privateRules(core.store, target),
    vulns: {
      matchInventory: (target, items, signal) => bound().matchInventory(target, items, signal),
      findingsByPackage: (target) => bound().findingsByPackage(target),
    },
    now: () => Date.now(),
    random: Math.random,
    yieldTo: () => new Promise((resolve) => setImmediate(resolve)),
    background,
    changes: () => serverChanges(core),
    sleep: (ms, signal) => delay(ms, undefined, { signal }),
  });
  vulns = createVulnsFor(core, service);
  const api = monitorApi(service);
  instances.set(core, api);
  vulnsOf.set(core, vulns);
  onLifecycle(core, {
    releaseOrigin: (origin) => service.releaseOrigin(origin),
    close: () => {
      service.close();
      vulns?.close();
      endPrompts();
    },
  });
  return api;
}

/** The vulnerability data service of a core (WP 16.11), beside its monitor service. */
export function vulnsService(core: CoreServices): VulnsService {
  monitorService(core);
  return vulnsOf.get(core)!;
}
