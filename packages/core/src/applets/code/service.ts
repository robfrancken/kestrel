import { runtimeInternals } from '#core/runtime/internals';
import { onLifecycle } from '#core/runtime/lifecycle';
import type { CoreServices } from '#core/services';
import { createEnvironmentService, type EnvironmentService } from './environments';
import type { RunRecords } from './records';
import { createCodeRuns, type CodeRuns } from './runs';
import { dockerRunner } from './runners/docker';
import { localRunner } from './runners/local';
import { createServerRunner } from './runners/server';
import { createScratchpadService, type ScratchpadService } from './scratchpads';

// The code applet's core service, created on first use per core (like runtimeInternals). It stops its runs when their
// window goes away and when the core closes.

export interface CodeService {
  runs: CodeRuns;
  /** Every run's in-memory record, for run history and the timeline (query-lens design §6.1). */
  records: RunRecords;
  scratchpads: ScratchpadService;
  environments: EnvironmentService;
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
        internals.servers.open(serverId, origin, signal, 'code'),
      ),
    },
  });
  const deps = { services: core, projects: internals.projects };
  const created: CodeService = {
    runs,
    records: runs.records,
    scratchpads: createScratchpadService(deps),
    environments: createEnvironmentService(deps),
  };
  services.set(core, created);
  onLifecycle(core, { releaseOrigin: (origin) => runs.releaseOrigin(origin), close: () => runs.closeAll() });
  return created;
}
