import { brand } from '@suite/brand';

import { notImplemented, type CoreServices } from '../services';
import { createConnectionManager } from './connection-manager';
import { createPromptManager } from './prompts';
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
 * WP 1.6a builds secrets, prompts, connections and sessions; `results` (1.6b) and `safety` (1.6c) are still WP 0.2's
 * stubs.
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
    results: {
      create: fail('Results'),
      info: fail('Results'),
      rows: fail('Results'),
      cell: fail('Results'),
      view: reject('Result views'),
      iterate: fail('Results'),
      setEditable: fail('Results'),
      close: () => undefined,
    },
    safety: {
      effectiveLevel: fail('The safety gate'),
      check: reject('The safety gate'),
      confirmationFor: fail('The safety gate'),
    },
  };
}
