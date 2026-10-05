# @suite/core

The core process (spec 01 §2.2): it serves the RPC API to every window, and owns connections, sessions, results, the safety gate, the app store and jobs. `apps/desktop/src/core-entry.ts` calls `startCore()` inside an Electron utility process.

WP 0.2 built the skeleton. Most services are still stubs that answer `UNSUPPORTED`, naming the WP that implements them.

## Public API

| Export                                                | What it is                                                                                                                                                                                                                                                                 |
| ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `startCore(options)`                                  | Wires the services, discovers handlers and drivers, and serves each window port the main process hands over on `parentPort`. Returns `{ services, connect(transport), close() }`. Tests pass `parentPort: null` and call `connect()` with one end of `createMemoryPair()`. |
| `ParentPortLike`, `WINDOW_PORT_MESSAGE`               | The structural type of `process.parentPort`, and the `{ type: 'window-port', windowId? }` hand-over message                                                                                                                                                                |
| `CoreServices` and its parts                          | The frozen service interfaces of 02 §6.2–6.3: `SecretBroker`, `DriverRegistry`, `ConnectionManager`, `ManagedSession`, `ResultStore`, `ResultWriter`, `SafetyGate`, `JobManager`, `JobHandle`, `EventBus`, `Logger`, `CorePaths`                                           |
| `AppStore`, `createMemoryStore(options?)`             | The app database interface (02 §6.1) and a complete in-memory implementation for tests                                                                                                                                                                                     |
| `defineHandlers`, `pendingHandlers`, `HandlerContext` | For handler files (02 §6.4)                                                                                                                                                                                                                                                |
| `createFileLogger`, `silentLogger`                    | JSON-lines logs in `<dataDir>/logs`, rotated at 5 MB with 5 files, secrets redacted (01 §4.10)                                                                                                                                                                             |
| `notImplemented(what, wp)`                            | The UNSUPPORTED error stubs throw                                                                                                                                                                                                                                          |

## Where things go

| Path                                                                            | Owner           | What                                                                                                                                                                                                                      |
| ------------------------------------------------------------------------------- | --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/handlers/*.ts`                                                             | per 02 §6.4     | One file per row of the table. Each default-exports `defineHandlers({ 'ns.method': (params, { signal, origin, services }) => … })`. Files are found with `import.meta.glob`; a method registered twice throws at startup. |
| `src/applets/<id>/handlers/*.ts`                                                | the applet's WP | A later applet's handlers (spec 01 §3.3). Found by the same glob; a file here may register only `<id>.*` methods.                                                                                                         |
| `src/drivers/*.ts`                                                              | 0.2             | One file per driver package, default-exporting its descriptor (or an array of them).                                                                                                                                      |
| `src/runtime/index.ts`                                                          | 1.6             | `createRuntime()`: secrets, connections, results, safety. Stub.                                                                                                                                                           |
| `src/store/index.ts`                                                            | 1.7             | `openStore()`: the memory store until the SQLite store lands.                                                                                                                                                             |
| `src/jobs/index.ts`                                                             | 2.5             | `createJobManager()`. Stub: lists nothing, refuses to start.                                                                                                                                                              |
| `src/server/**`, `start.ts`, `services.ts`, `store/types.ts`, `store/memory.ts` | 0.2             | Skeleton, interfaces, memory store.                                                                                                                                                                                       |

Today only `drivers.list` answers; it lists `mysql`, `mariadb`, `postgres` and `sqlite`, whose descriptors have real `info` but no implementation yet.

## Tests

`pnpm vitest run packages/core`. `test/native.test.ts` checks that better-sqlite3 loads.
