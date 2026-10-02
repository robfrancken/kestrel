# @freetable/rpc

A typed RPC client and server over any message port. The renderer uses it to talk to the core, and the core uses it to talk to the main process. The catalogs come from `@freetable/contracts`.

The package has no `electron` import and no Node built-ins, so it runs in the renderer, the core, the main process and a plain browser.

## Protocol

Every message is JSON-compatible data:

- `hello`: the handshake. The client sends its contract version; the server answers with its own.
- `req` / `res`: a request and its response. Failed requests carry a plain `FtError`.
- `cancel`: the client gave up on a request.
- `evt`: an event from the server.

The rules:

- **Handshake.** The client queues requests until the server's `hello` arrives. If the major versions differ, the server answers every request with `CONTRACT_MISMATCH`. It also gives that answer to a request sent before `hello`.
- **Order.** Messages on one port arrive in order, so an event the server emits before a response arrives before that response.
- **Validation.** The server validates params with the catalog's zod schema. Bad params get `INVALID_INPUT`, with the zod issues in `data.issues`. Results are validated only when `validateResults` is set, which tests do.
- **Uncloneable params.** A call whose params can't cross the port (`transport.send` throws, e.g. a `DataCloneError`) rejects with `INVALID_INPUT` too — the params themselves are the invalid input, just caught on the way out instead of by the server's schema.
- **Errors.** A handler's `FtError` reaches the client with every field intact. Anything else becomes `INTERNAL`, and its text is never sent.
- **Size.** Nothing checks the 16 MB per-message limit (spec 02 §4.5) at run time, because measuring every message would cost a serialization. Methods that return rows cap them in their params schemas instead (for example, 5,000 rows per `results.rows` window).

## Transports

```ts
interface RpcTransport {
  send(message: RpcMessage): void;
  onMessage(listener: (message: unknown) => void): () => void;
  onClose?(listener: () => void): () => void;
  close(): void;
}
```

- `messagePortTransport(port)`: a DOM `MessagePort` (the renderer's window port), or a Node `MessagePort`.
- `electronPortTransport(port)`: Electron's `MessagePortMain`, or a utility process's `process.parentPort`. Its parameter is typed structurally (`ElectronPortLike`), so this package needs no `electron` import.
- `createMemoryPair()`: two connected in-memory ends, for tests and the browser mock mode. Delivery is asynchronous and in order. Each message is a structured clone, and a message waits until the receiving end adds a listener, just as a real port waits for `start()`.

## Client

```ts
import { createCoreClient } from '@freetable/rpc';

const core = createCoreClient(messagePortTransport(port), { windowId });
await core.ready; // optional: calls made earlier are queued

const { connections } = await core.connections.list();
const detected = await core.connections.external.detect();

const controller = new AbortController();
const tested = core.connections.test({ draft }, { signal: controller.signal });
controller.abort(); // sends `cancel`; `tested` rejects with CANCELLED

const off = core.on('connection.state', (event) => update(event));
off();

core.close();
```

- Every method is typed from `CORE_METHODS`. Methods with no params take none.
- Every call returns a promise. A failure rejects with an `FtErrorException`.
- `ready` resolves after the handshake. It rejects with `CONTRACT_MISMATCH` when the major versions differ; every call then rejects the same way.
- `close()` rejects pending calls with `CORE_RESTARTED`. The same happens when the transport reports that the other side has gone. A closed client stays closed, so after a core restart, create a new client on the new port.
- `createMainClient(transport)` is the core's client for `main.*`.
- `createRpcClient({ transport, methods, events, contractVersion })` builds a client for any catalog.

## Server

```ts
import { createCoreServer } from '@freetable/rpc';

const server = createCoreServer({
  handlers: {
    'drivers.list': () => registry.list(),
    'query.run': async (params, { signal, origin, emit }) => {
      emit('query.statementStarted', { … }); // origin-routed: only this window
      return { runId };
    },
  },
});

const origin = server.connect(electronPortTransport(windowPort));
server.broadcast('settings.changed', { settings, keys }); // every window
server.toOrigin(origin, 'job.progress', progress); // one window, later
server.disconnect(origin);
```

- Handlers receive the parsed params (with defaults applied) and a context:
  - `signal` aborts when the client cancels the request or disconnects.
  - `origin` identifies the connection.
  - `emit` sends an origin-routed event to the window that made the request.
- A method with no handler answers `UNSUPPORTED`.
- `broadcast` accepts only broadcast events, and `emit` and `toOrigin` accept only origin-routed ones. Types enforce this, and a run-time check backs it up.
- `toError` (optional) maps thrown values to the `FtError` that is sent. The default is `toFtError`.
- `createMainServer({ handlers })` is the main process's server for `main.*`.
- `createRpcServer({ methods, events, contractVersion, handlers })` builds a server for any catalog.
