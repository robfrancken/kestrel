import { brand } from '@suite/brand';
import type { EgressGate } from '@suite/egress';

import { createNotificationsService } from '../notifications/service';
import { createCoreEgress } from '../egress';
import { createProjectsService } from '../projects/service';
import { createServersService } from '../servers/service';
import type { CoreServices } from '../services';
import { timelineApprovalRecorder } from '../timeline/approvals';
import { createTimelineService } from '../timeline/service';
import { createConnectionManager } from './connection-manager';
import { createEditsService } from './edits';
import { registerServices } from './internals';
import { createPromptManager } from './prompts';
import { createProtection } from './protection';
import { createQueryRunner } from './query/runner';
import { createResultStore } from './results/store';
import { createSafetyGate, dialectFromEngine } from './safety';
import { createSchemaService } from './schema/service';
import { createSecretBroker } from './secrets';
import { defaultSshApi, type SshApi } from './ssh-api';
import { createStructureService } from './structure';
import { createTableService } from './table';

/** What the runtime gets to build on. */
export type RuntimeDeps = Omit<CoreServices, 'secrets' | 'connections' | 'results' | 'safety' | 'jobs'>;

export type Runtime = Pick<CoreServices, 'secrets' | 'connections' | 'results' | 'safety'>;

/** Test seams. */
export interface RuntimeOverrides {
  ssh?: SshApi;
  now?: () => Date;
  egress?: EgressGate;
}

/**
 * The connection runtime: secrets, connections and sessions, results and the safety gate (spec 01 §4.1–4.5).
 * WP 1.6a builds secrets, prompts, connections and sessions, 1.6b the result store, 1.6c the safety gate
 * and the query runner, and 1.6d the schema caches, table browsing, edits and structure changes.
 */
export function createRuntime(deps: RuntimeDeps, overrides: RuntimeOverrides = {}): Runtime {
  const { store, main, drivers, events, logger } = deps;
  const prompts = createPromptManager({ events });
  const ssh = overrides.ssh ?? defaultSshApi;
  // Created now, opens nothing until asked (suite principles §3.2, PERF-1).
  const egress = overrides.egress ?? createCoreEgress({ store, logger });
  const secrets = createSecretBroker({ store, main, prompts, logger, drivers });
  const now = overrides.now ? { now: overrides.now } : {};
  const results = createResultStore({ paths: deps.paths, logger });
  // The safety gate, with the ladder and the Projects it reads, needs no connection, and the connection manager runs
  // startup SQL through it (database 1.x §7.3): they come first.
  const projects = createProjectsService({ store, events, logger });
  // The gate reads team floors from the safety ladder, so the ladder comes first.
  const protection = createProtection({ store, prompts, projects, logger, ...now });
  const safety = createSafetyGate({
    store,
    floors: protection,
    // No driver for the engine (UNSUPPORTED): the gate's own fallback.
    dialectOf: (config) => {
      try {
        return drivers.get(config.engine).createDialect(null).sqlToolsDialect;
      } catch {
        return dialectFromEngine(config);
      }
    },
    ...now,
  });
  const connections = createConnectionManager({
    store,
    secrets,
    drivers,
    events,
    logger,
    prompts,
    ssh,
    egress,
    applicationName: brand.name,
    main,
    safety,
  });
  const invalidateRuntime = connections.invalidate.bind(connections);
  const schema = createSchemaService({ connections, events, invalidateRuntime });
  // Every path that reports DDL (the query runner, RuntimeInternals.invalidate) goes through the manager's
  // invalidate: the schema caches are dropped with the runtime's own.
  connections.invalidate = (connectionId) => {
    invalidateRuntime(connectionId);
    schema.invalidate(connectionId);
  };
  const timeline = createTimelineService({ store, events, logger, ...now });
  // Decisions on protected Project environments go to the Project's timeline (suite principles §6).
  protection.setRecorder(timelineApprovalRecorder(timeline, logger));
  registerServices(connections, {
    queries: createQueryRunner({ connections, results, safety, store, events, logger, schema, ...now }),
    schema,
    table: createTableService({ connections, results, safety, schema }),
    edits: createEditsService({ connections, safety, schema }),
    structure: createStructureService({ connections, safety, schema, events }),
    projects,
    servers: createServersService({ store, events, ssh, prompts, secrets, egress }),
    protection,
    timeline,
    notifications: createNotificationsService({ store, events, ...now }),
  });
  return { secrets, connections, results, safety };
}
