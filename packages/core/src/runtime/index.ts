import { brand } from '@suite/brand';

import { notImplemented, type CoreServices } from '../services';
import { createConnectionManager } from './connection-manager';
import { createPromptManager } from './prompts';
import { createResultStore } from './results/store';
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

const pending = (what: string) => notImplemented(what, '1.6');
const reject = (what: string) => (): Promise<never> => Promise.reject(pending(what));
const fail = (what: string) => (): never => {
  throw pending(what);
};

/**
 * The connection runtime: secrets, connections and sessions, results and the safety gate (spec 01 §4.1–4.5).
 * WP 1.6a builds secrets, prompts, connections and sessions, and 1.6b the result store; `safety` (1.6c) is still WP
 * 0.2's stub.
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
  return {
    secrets,
    connections,
    results: createResultStore({ paths: deps.paths, logger }),
    safety: {
      effectiveLevel: fail('The safety gate'),
      check: reject('The safety gate'),
      confirmationFor: fail('The safety gate'),
    },
  };
}
