import { notImplemented, type CoreServices } from '../services';
import { registerInternals } from './internals';
import { createPromptManager } from './prompts';

/** What the runtime gets to build on. */
export type RuntimeDeps = Omit<CoreServices, 'secrets' | 'connections' | 'results' | 'safety' | 'jobs'>;

export type Runtime = Pick<CoreServices, 'secrets' | 'connections' | 'results' | 'safety'>;

const pending = (what: string) => notImplemented(what, '1.6');
const reject = (what: string) => (): Promise<never> => Promise.reject(pending(what));
const fail = (what: string) => (): never => {
  throw pending(what);
};

/**
 * The connection runtime: secrets, connections and sessions, results and the safety gate (spec 01 §4.1–4.5).
 * WP 0.2 stub: every call fails with UNSUPPORTED. WP 1.6 replaces this file.
 */
export function createRuntime(deps: RuntimeDeps): Runtime {
  const prompts = createPromptManager({ events: deps.events });
  const runtime: Runtime = {
    secrets: {
      get: reject('Reading secrets'),
      encrypt: reject('Encrypting secrets'),
      status: reject('Secret storage status'),
    },
    connections: {
      open: reject('Opening connections'),
      close: reject('Closing connections'),
      info: () => null,
      test: reject('Testing connections'),
      session: reject('Sessions'),
      closeSession: reject('Sessions'),
      dialect: fail('Dialects'),
      structure: reject('Table structure'),
      toolEndpoint: reject('Tool endpoints'),
    },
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
  registerInternals(runtime.connections, {
    prompts,
    invalidate: () => undefined,
    releaseOrigin: (origin) => {
      prompts.cancelForOrigin(origin);
      return Promise.resolve();
    },
  });
  return runtime;
}
