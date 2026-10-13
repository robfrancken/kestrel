import { runtimeInternals } from '../../runtime/internals';
import { onLifecycle } from '../../runtime/lifecycle';
import type { CoreServices } from '../../services';
import { createCodeRuns, type CodeRuns } from './runs';
import { dockerRunner } from './runners/docker';
import { localRunner } from './runners/local';
import { createServerRunner } from './runners/server';

// The code applet's core service, created on first use per core (like runtimeInternals). It stops its runs when their
// window goes away and when the core closes.

export interface CodeService {
  runs: CodeRuns;
}

const services = new WeakMap<CoreServices, CodeService>();

export function codeService(core: CoreServices): CodeService {
  const existing = services.get(core);
  if (existing) return existing;
  const internals = runtimeInternals(core);
  const runs = createCodeRuns({
    services: core,
    protection: internals.protection,
    runners: {
      local: localRunner,
      docker: dockerRunner,
      server: createServerRunner((serverId, origin, signal) =>
        internals.servers.open(serverId, origin, signal),
      ),
    },
  });
  const created: CodeService = { runs };
  services.set(core, created);
  onLifecycle(core, { releaseOrigin: (origin) => runs.releaseOrigin(origin), close: () => runs.closeAll() });
  return created;
}
