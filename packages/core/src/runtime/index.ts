import { brand } from '@suite/brand';

import type { CoreServices } from '../services';
import { createConnectionManager } from './connection-manager';
import { registerQueries } from './internals';
import { createPromptManager } from './prompts';
import { createQueryRunner } from './query/runner';
import { createResultStore } from './results/store';
import { createSafetyGate } from './safety';
import { createSecretBroker } from './secrets';
import { defaultSshApi, type SshApi } from './ssh-api';

/** What the runtime gets to build on. */
export type RuntimeDeps = Omit<CoreServices, 'secrets' | 'connections' | 'results' | 'safety' | 'jobs'>;

export type Runtime = Pick<CoreServices, 'secrets' | 'connections' | 'results' | 'safety'>;

/** Test seams. */
export interface RuntimeOverrides {
  ssh?: SshApi;
  now?: () => Date;
}

/**
 * The connection runtime: secrets, connections and sessions, results and the safety gate (spec 01 §4.1–4.5).
 * WP 1.6a builds secrets, prompts, connections and sessions, 1.6b the result store and 1.6c the safety gate
 * and the query runner.
 */
export function createRuntime(deps: RuntimeDeps, overrides: RuntimeOverrides = {}): Runtime {
  const { store, main, drivers, events, logger } = deps;
  const prompts = createPromptManager({ events });
  const ssh = overrides.ssh ?? defaultSshApi;
  const secrets = createSecretBroker({ store, main, prompts, logger, drivers });
  const connections = createConnectionManager({
    store,
    secrets,
    drivers,
    events,
    logger,
    prompts,
    ssh,
    applicationName: brand.name,
  });
  const now = overrides.now ? { now: overrides.now } : {};
  const results = createResultStore({ paths: deps.paths, logger });
  const safety = createSafetyGate({ store, ...now });
  registerQueries(
    connections,
    createQueryRunner({ connections, results, safety, store, events, logger, ...now }),
  );
  return { secrets, connections, results, safety };
}
