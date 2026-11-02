# @suite/driver-protocol-sdk-node

Serve database engines to {brand} from a Node program, over external driver protocol 1.0. The protocol is specified in [`docs/protocols/external-driver.md`](../../docs/protocols/external-driver.md), which is normative; this README covers what the SDK does for you and what is still yours to do.

The SDK isn't published to npm. Use it from this repository.

## Writing a driver

A Node driver implements the same `DriverDescriptor` a built-in driver does (`@suite/driver-api`, spec 02 §7), then hands it to the SDK:

```ts
import { serveStdio } from '@suite/driver-protocol-sdk-node';

import { csvDescriptor, csvProfile } from './csv';

serveStdio(
  [
    {
      descriptor: csvDescriptor,
      // Whether `introspector.tables` exists: initialize's `bulkTables`. Default false.
      bulkTables: true,
      // Optional: a session's own dialect profile, sent in `session.open`. It must keep the manifest's lexer.
      profileFor: (server) =>
        server.versionNumber !== null && server.versionNumber >= 20000 ? csvProfile : null,
    },
  ],
  { driver: { name: 'CSV files', version: '0.1.0' } },
);
```

Each engine's id is `descriptor.info.engine`, and it must be one the manifest lists.

The SDK:

- does the handshake: it speaks protocol 1.0, and answers any host whose major is 1;
- parses every message from the host with the protocol's schemas, answering an unknown method with `-32601` and bad params with `-32602`, and ignores anything that isn't a request or a host notification;
- keeps your sessions under ids of its own (`s1`, `s2`, …) and refuses calls for a session it didn't open;
- turns the host's `WireConnectParams` into `ConnectParams`: no `socketFactory` and no `fetch`, and behind a relay `ssl.servername` defaults to the configured host;
- sends `capabilitiesFor(server)` as protocol 1.0 carries it: `backup: null`, no `security`, and `features` cut to `explainPlan`, `explainAnalyze`, `processList`, `locks`, `serverStatus`, `serverVariables`, `principals` and `privileges`;
- streams rows with credits. `onRows` waits for a credit before each message and resolves after its last one, so await it, as every driver must, and your own backpressure carries over. A batch whose JSON passes 4 MiB goes out as several messages;
- forwards `introspect.*` and `admin.*` calls to your introspector and descriptor, and sends each statement you report to `opts.onStatement` to the host before the call's answer;
- answers `session.cancel` with `descriptor.cancel(session, connectAux)`, where `connectAux` connects again with the session's own params;
- answers every thrown error with `toJsonRpcError`.

What stays yours:

- **Connect in `connect`.** `session.open` must have connected before it answers. For a remote host, `host` and `port` are a relay's, and {brand} fails the session when the relay saw no connection.
- **Throw `SuiteError`s** (`suiteError(code, message)` from `@suite/contracts`) with one of the codes a driver may name: `QUERY_ERROR`, `CONNECTION_REFUSED`, `CONNECTION_TIMEOUT`, `CONNECTION_LOST`, `AUTH_FAILED`, `TLS_ERROR`, `DATABASE_NOT_FOUND`, `CANCELLED`, `TIMEOUT`, `READ_ONLY_VIOLATION`, `UNSUPPORTED`, `INVALID_INPUT`, `NOT_FOUND` and `IO_ERROR`. Anything else reaches {brand} as `Internal error`, with no text, so a path or a stack never leaves the driver.
- **End a cancelled execution with `CANCELLED`.**
- **Claim no more than the manifest.** A session's `capabilities.features` must be a subset of its engine's in the manifest.
- **Keep a row under 16 MiB of JSON.** Protocol 1.0 has no larger cells; the SDK fails an execution with `QUERY_ERROR` rather than send one.

To test a driver without a process, serve it over a memory pair:

```ts
import { createMemoryTransportPair } from '@suite/driver-api/protocol';
import { serveDriver } from '@suite/driver-protocol-sdk-node';

const [host, driver] = createMemoryTransportPair();
const { closed } = serveDriver(engines, driver, { driver: { name: 'CSV files', version: '0.1.0' } });
// Send JSON-RPC requests on `host`; `closed` resolves after `exit`, or when `host.close()` ends its side.
```

## stdin and stdout

- **stdout carries protocol messages and nothing else.** `serveStdio` sends `console.log`, `console.info` and `console.debug` to stderr, but a library that writes to `process.stdout` itself still breaks the protocol, and {brand} stops the driver. Log to stderr: {brand} keeps it as the driver's log, cut and rate-limited.
- **Never log `ConnectParams`, the password or the TLS key,** nor a message that carries them (a connection string, an error from your database library that quotes them). {brand} redacts the session's secrets from everything a driver sends, stderr included, but only the values it gave you: a password your library transformed, or one of another session, gets through. Log what happened, never the credentials it happened with.
- **Exit within 2 s of stdin's end,** whatever the driver is doing. That is how a driver never outlives {brand}, even one that was killed. `serveStdio` closes every session and exits (code 0) when stdin ends or the host sends `exit`, waiting at most 1 s for your sessions' `close()`. Don't keep the process alive with work of your own past that point, and don't block the event loop.

## The manifest

{brand} lists a driver from its manifest alone, `suite-driver.json`, without running it. It lives in `<data folder>/drivers/<id>/<version>/`, next to the binaries it names. `DriverManifestSchema` (`@suite/driver-api/protocol`, `manifest.ts`) is its schema, and the protocol document's §3 has every rule. In short:

```json
{
  "manifest": 1,
  "id": "csv",
  "name": "CSV files",
  "version": "0.1.0",
  "protocol": "1.0",
  "license": "MIT",
  "repository": "https://example.com/csv-driver",
  "binaries": {
    "darwin-arm64": { "path": "bin/csv-driver", "sha256": "<64 lower-case hex digits>" },
    "win32-x64": { "path": "bin/csv-driver.exe", "sha256": "<64 lower-case hex digits>" }
  },
  "engines": [
    { "info": { "engine": "csv", "…": "…" }, "profile": { "sqlToolsDialect": "generic", "…": "…" } }
  ]
}
```

- `engines[].info` is `DriverInfo` without `icon`, `external` and `unavailable`, with the same capability rules as above. An engine id, URL scheme or file extension a built-in driver uses is refused.
- Only the `password` field holds a secret. An `options.<name>` that names one (`token`, `apiKey`…) is refused: options are stored in plain text.
- `sha256` is the binary's. {brand} checks it before every start, so rebuild the manifest with each binary.
- `engines[].profile` is the dialect profile below.

## Choosing `sqlToolsDialect`

{brand} quotes names and writes literals with the profile, but its safety gate reads every statement with the lexer `sqlToolsDialect` names. If the two disagree, a value or a name could end its quote early in the lexer's reading, and SQL could be hidden from the gate. So:

1. Pick the lexer that reads your engine's quoted names and strings the way the engine does.
2. If none does, pick `generic`.
3. Make the profile agree with that lexer: `identifier` must be one of its quotes, and `string.backslashEscapes` what it does (`LEXER_QUOTING`; the schema refuses anything else).

| `sqlToolsDialect`                   | quoted names | backslash escapes |
| ----------------------------------- | ------------ | ----------------- |
| `postgres`, `duckdb`, `cockroachdb` | `"`          | no                |
| `redshift`                          | `"`          | yes               |
| `mysql`, `mariadb`                  | `` ` ``      | yes               |
| `sqlite`, `sqlserver`               | `"`, `` ` `` | no                |
| `generic`                           | `"`, `` ` `` | no                |

A session's `profile`, when `profileFor` sends one, must keep the manifest's `sqlToolsDialect`.

## Shipping it as an executable

{brand} runs executables only: a manifest names a binary per platform, started by path with no shell and no interpreter. Ship a Node driver as a [single executable application](https://nodejs.org/api/single-executable-applications.html):

1. Bundle the driver and its dependencies, this SDK included, into one CommonJS file, e.g. `esbuild src/main.ts --bundle --platform=node --format=cjs --outfile=dist/driver.cjs`.
2. Write `sea-config.json`: `{ "main": "dist/driver.cjs", "output": "dist/sea-prep.blob", "disableExperimentalSEAWarning": true }`. The warning would otherwise open the driver's log.
3. Run `node --experimental-sea-config sea-config.json`, copy the `node` binary, and inject the blob with `postject` as Node's documentation shows for your platform (on macOS remove the signature first and sign again after; on Windows the binary's name ends in `.exe`).
4. Build once per platform you list, on that platform, and put each binary's SHA-256 in the manifest.

On POSIX the binary must be executable and, with its folders, owned by the user and writable by no one else.
