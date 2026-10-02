import {
  CORE_METHODS,
  ftError,
  type CoreMethodName,
  type ParsedParamsOf,
  type ResultOf,
} from '@freetable/contracts';
import type { CoreHandlers } from '@freetable/rpc';

import type { CoreServices, OriginPort } from '../services';
import type {} from './glob';

// Spec 02 §6.4: handler modules. Each file in src/handlers/ default-exports defineHandlers({...}); the core finds
// them with import.meta.glob (spec 01 §3.2), so parallel WPs never edit a shared registry.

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
    Promise.reject(ftError('UNSUPPORTED', `${method} is not implemented yet (WP ${wp})`));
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
    const file = path.split('/').pop() ?? path;
    if (!module.default) throw ftError('INTERNAL', `Handler file ${file} has no default export`);
    for (const [method, handler] of Object.entries(module.default)) {
      if (!Object.hasOwn(CORE_METHODS, method))
        throw ftError('INTERNAL', `Handler file ${file} registers unknown method ${method}`);
      const name = method as CoreMethodName;
      const existing = found.get(name);
      if (existing)
        throw ftError('INTERNAL', `Method ${method} is registered twice: in ${existing.file} and ${file}`);
      found.set(name, { file, handler });
    }
  }
  return found;
}

/** The handler modules in src/handlers/, found at build time. */
export function loadHandlerModules(): Record<string, { default?: CoreHandlerMap }> {
  return import.meta.glob<{ default?: CoreHandlerMap }>('../handlers/*.ts', { eager: true });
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
