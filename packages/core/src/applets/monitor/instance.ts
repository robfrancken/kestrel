import path from 'node:path';

import { brand } from '@suite/brand';
import { formatDeepLink } from '@suite/contracts';
import type { OriginPort } from '@suite/rpc';
import { v7 as uuidv7 } from 'uuid';

import { createEolFeed, readEol } from '#core/eol';
import { logPipeline } from '#core/logs';
import { runtimeInternals } from '#core/runtime/internals';
import { onLifecycle } from '#core/runtime/lifecycle';
import { resolveServerApps } from '#core/servers/server-apps';
import type { CoreServices } from '#core/services';
import { monitorApi, type MonitorApi } from './api';
import { monitorRemote, setMonitorRemote } from './parts';
import { createMonitorRemote } from './remote/remote';
import { createMonitorService, type MonitorInternals } from './service';

// The monitor service of a core (monitor applet design §4.1): created by its first monitor.* call, as the other
// applets' are (spec 01 §3.1), and closed with the core. Its checks nobody started run under an origin with no window,
// which the prompt manager answers at once with the error the prompt stood for.

const instances = new WeakMap<CoreServices, MonitorApi>();
const internalsOf = new WeakMap<CoreServices, MonitorInternals>();

// WP 16.3: the remote reads, registered when the applet's module loads, at the core's start (a test sets its fake).
setMonitorRemote(createMonitorRemote());

export function monitorService(core: CoreServices): MonitorApi {
  const existing = instances.get(core);
  if (existing) return existing;
  const internals = runtimeInternals(core);
  const background: OriginPort = { id: `monitor:${uuidv7()}`, windowId: null };
  const endPrompts = internals.prompts.withoutPrompts(background);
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
    now: () => Date.now(),
    random: Math.random,
    yieldTo: () => new Promise((resolve) => setImmediate(resolve)),
    background,
  });
  const api = monitorApi(service);
  instances.set(core, api);
  internalsOf.set(core, service);
  onLifecycle(core, {
    releaseOrigin: (origin) => service.releaseOrigin(origin),
    close: () => {
      service.close();
      endPrompts();
    },
  });
  return api;
}

/** The service behind monitorService(core), for the Phase 2 parts built on its watched Servers (vulns/instance.ts). */
export function monitorInternals(core: CoreServices): MonitorInternals {
  monitorService(core);
  return internalsOf.get(core)!;
}
