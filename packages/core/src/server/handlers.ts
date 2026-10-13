import {
  CORE_METHODS,
  suiteError,
  type CoreMethodName,
  type ParsedParamsOf,
  type ResultOf,
} from '@suite/contracts';
import type { CoreHandlers } from '@suite/rpc';

import type { CoreServices, OriginPort } from '../services';
import type {} from './glob';

// Spec 02 §6.4: handler modules. Each file in src/handlers/ (shared and Database methods) or
// src/applets/<id>/handlers/ (a later applet's `<id>.*` methods, spec 01 §3.3) default-exports defineHandlers({...});
// the core finds them with import.meta.glob (spec 01 §3.2), so parallel WPs never edit a shared registry.

export interface HandlerContext {
  /** Aborted when the client cancels the request or its window disconnects. */
  signal: AbortSignal;
  /** The window that sent the request: for origin-routed events and prompts. */
  origin: OriginPort;
  services: CoreServices;
}

type Methods = typeof CORE_METHODS;
/** A method whose result is `void` (sent as null) may simply return nothing. */
type Returned<R> = [R] extends [null] ? R | void : R;

export type CoreHandler<M extends CoreMethodName> = (
  params: ParsedParamsOf<Methods, M>,
  ctx: HandlerContext,
) => Returned<ResultOf<Methods, M>> | Promise<Returned<ResultOf<Methods, M>>>;

export type CoreHandlerMap = { [M in CoreMethodName]?: CoreHandler<M> };

/** Declares a handler file's methods with their exact param and result types. */
export function defineHandlers(handlers: CoreHandlerMap): CoreHandlerMap {
  return handlers;
}

/** Handlers that reject with UNSUPPORTED until `wp` implements them (WP 0.2's stub files). */
export function pendingHandlers(wp: string, methods: readonly CoreMethodName[]): CoreHandlerMap {
  const stub = (method: string) => (): Promise<never> =>
    Promise.reject(suiteError('UNSUPPORTED', `${method} is not implemented yet (WP ${wp})`));
  return Object.fromEntries(methods.map((method) => [method, stub(method)]));
}

/**
 * Merges handler modules into one map, keyed by method. Throws when two files register the same method, or a file
 * registers a name that isn't in the catalog. `modules` maps a file path to its module, as import.meta.glob returns.
 */
export function collectHandlers(
  modules: Record<string, { default?: CoreHandlerMap }>,
): Map<CoreMethodName, { file: string; handler: CoreHandler<CoreMethodName> }> {
  const found = new Map<CoreMethodName, { file: string; handler: CoreHandler<CoreMethodName> }>();
  for (const [path, module] of Object.entries(modules).sort(([a], [b]) => a.localeCompare(b))) {
    const { file, applet } = handlerFile(path);
    if (!module.default) throw suiteError('INTERNAL', `Handler file ${file} has no default export`);
    for (const [method, handler] of Object.entries(module.default)) {
      if (!Object.hasOwn(CORE_METHODS, method))
        throw suiteError('INTERNAL', `Handler file ${file} registers unknown method ${method}`);
      if (applet !== null && !method.startsWith(`${applet}.`))
        throw suiteError(
          'INTERNAL',
          `Handler file ${file} registers ${method}; applet ${applet} registers only ${applet}.* methods`,
        );
      const name = method as CoreMethodName;
      const existing = found.get(name);
      if (existing)
        throw suiteError('INTERNAL', `Method ${method} is registered twice: in ${existing.file} and ${file}`);
      found.set(name, { file, handler });
    }
  }
  return found;
}

/** A handler file's name for messages, and the applet whose folder holds it (null for src/handlers/). */
function handlerFile(path: string): { file: string; applet: string | null } {
  const name = path.split('/').pop() ?? path;
  const applet = /(?:^|\/)applets\/([^/]+)\/handlers\/[^/]+$/.exec(path)?.[1] ?? null;
  return { file: applet === null ? name : `applets/${applet}/handlers/${name}`, applet };
}

/** The handler modules in src/handlers/ and src/applets/<id>/handlers/, found at build time. */
export function loadHandlerModules(): Record<string, { default?: CoreHandlerMap }> {
  return import.meta.glob<{ default?: CoreHandlerMap }>(['../handlers/*.ts', '../applets/*/handlers/*.ts'], {
    eager: true,
  });
}

/** Adapts core handlers to the RPC server: each receives the services in its context. */
export function toRpcHandlers(
  handlers: ReturnType<typeof collectHandlers>,
  services: CoreServices,
): CoreHandlers {
  const rpc: Record<string, unknown> = {};
  for (const [method, { handler }] of handlers) {
    rpc[method] = (params: never, ctx: { signal: AbortSignal; origin: OriginPort }) =>
      handler(params, { signal: ctx.signal, origin: ctx.origin, services });
  }
  return rpc;
}
