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
import { expectedPorts, privateRules, projectRoot } from './projects';
import { readHardening } from './remote/hardening';
import { createMonitorRemote } from './remote/remote';
import { createMonitorService } from './service';

// The monitor service of a core (monitor applet design §4.1): created by its first monitor.* call, as the other
// applets' are (spec 01 §3.1), and closed with the core. Its checks nobody started run under an origin with no window,
// which the prompt manager answers at once with the error the prompt stood for.

const instances = new WeakMap<CoreServices, MonitorApi>();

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
    now: () => Date.now(),
    random: Math.random,
    yieldTo: () => new Promise((resolve) => setImmediate(resolve)),
    background,
  });
  const api = monitorApi(service);
  instances.set(core, api);
  onLifecycle(core, {
    releaseOrigin: (origin) => service.releaseOrigin(origin),
    close: () => {
      service.close();
      endPrompts();
    },
  });
  return api;
}
