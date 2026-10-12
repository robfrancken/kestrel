// Stand-ins for npm modules that load on first use (PERF-2, #62). The core bundle requires pg, pg-cursor, mysql2 and
// ssh2 for drivers a session may never use; the build (electron.vite.config.ts, `lazyExternals`) hands the bundle
// these proxies instead of a top-level require(), so each module loads the first time code touches it. Every use
// the drivers make of them (property reads, calls, `new`, statics, `instanceof`) goes to the real module.

type Load = () => unknown;

function once(load: Load): () => object {
  let value: object | undefined;
  return () => (value ??= load() as object);
}

/** A callable, constructible target with no own `prototype`, so the traps may report the real module's keys. */
const target = (): object => function stand() {}.bind(null);

function proxyOf(real: () => object): never {
  const handler: ProxyHandler<object> = {
    get: (_target, key) => Reflect.get(real(), key) as unknown,
    set: (_target, key, value) => Reflect.set(real(), key, value),
    has: (_target, key) => Reflect.has(real(), key),
    ownKeys: () => Reflect.ownKeys(real()),
    getOwnPropertyDescriptor(_target, key) {
      const descriptor = Reflect.getOwnPropertyDescriptor(real(), key);
      // The target has none of these: a proxy may only report them as configurable.
      return descriptor ? { ...descriptor, configurable: true } : undefined;
    },
    getPrototypeOf: () => Reflect.getPrototypeOf(real()),
    apply: (_target, thisArg, args) => Reflect.apply(real() as (...a: unknown[]) => unknown, thisArg, args),
    construct(_target, args, newTarget) {
      const constructor = real() as new (...a: unknown[]) => object;
      return Reflect.construct(constructor, args, newTarget === proxy ? constructor : newTarget) as object;
    },
  };
  const proxy: object = new Proxy(target(), handler);
  return proxy as never;
}

/** The whole module (`import pg from 'pg'`, `import Cursor from 'pg-cursor'`), loaded on first use. */
export function lazyModule<T = never>(load: () => T): T {
  return proxyOf(once(load));
}

/** One named export (`import { Client } from 'ssh2'`), loaded with its module on first use. */
export function lazyExport<T = never>(load: Load, name: string): T {
  const module = once(load);
  return proxyOf(() => (module() as Record<string, object>)[name]!);
}
