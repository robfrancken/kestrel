// The desktop build loads @duckdb/node-api on first use (WP 5.4 plan §2.3), and the core loads every driver at start.
// So no module here reads the library's exports while it loads: a value built from them (a set of type ids) is built
// the first time it's needed, then kept (test/lazy-load.test.ts).

/** `make()`'s result, made on the first call and kept. */
export function lazily<T>(make: () => T): () => T {
  let made: { value: T } | null = null;
  return () => (made ??= { value: make() }).value;
}
