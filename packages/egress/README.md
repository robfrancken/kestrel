# @suite/egress

The egress gate (suite principles §3.2): the only code in {brand} that opens outbound connections. The core and the main process each create one gate at start-up; it opens nothing until asked. `suite/no-raw-network` keeps raw `net`, `tls`, `http(s)` and global `fetch` out of every other package.

```ts
import { createEgressGate, memoryLedgerSink } from '@suite/egress';

const gate = createEgressGate({
  sink: memoryLedgerSink(),
  onDenied: (info) => log.warn('Egress denied', info),
});
gate.allowFor({ kind: 'connection', id }, [{ host, port, protocol: 'tcp' }], {
  applet: 'database',
  reason: 'database',
});
const socket = await gate.connectTcp({ host, port }, purpose);
```

## Rules

- **Configuration owners register rules** just before they connect, keyed by an `EgressSource` (`allowFor` replaces an owner's rules, `revokeOwner` removes them). A one-off action gets a rule that ends with it (`allow()` returns `revoke`, or set `expiresAt`).
- **Matching:** hosts compare exactly and case-insensitively, IPv6 brackets stripped; no wildcards, no subdomains. A rule without `port` matches any port. `tcp` and `ssh` rules cover raw sockets, `tls` rules cover `connectTls` and raw sockets, `https` rules cover `fetch`.
- **Anything else is refused** with `EGRESS_DENIED` (`data: { host, port, applet, reason }`), recorded as a blocked attempt and passed to `onDenied`. Nothing connects.
- **Loopback** (`localhost`, 127.0.0.0/8, `::1`) is always allowed and not listed. `loopback: 'listed'` (test builds only) lists it too. Listeners bind 127.0.0.1 only: use `listenLoopback`.

## Connecting

| Method                                 | For                                                                                                                                                                                                                                                                                                                                                                           |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `connectTcp(target, purpose, signal?)` | a connected socket: SSH's first hop (`protocol: 'ssh'`)                                                                                                                                                                                                                                                                                                                       |
| `socket(purpose)`                      | an unconnected socket whose `connect()` checks first: `ConnectParams.socketFactory` for pg and mysql2                                                                                                                                                                                                                                                                         |
| `connectTls(target, options, purpose)` | a direct TLS connection                                                                                                                                                                                                                                                                                                                                                       |
| `fetch(url, init, purpose)`            | https requests; each redirect hop (at most 5) is checked and recorded before it's followed, and credential headers are dropped on a change of origin. A hop to loopback after one that isn't is refused, and so is a redirect that would take the body to another origin. Only `method`, `headers`, `body` and `signal` are passed on, and `localhost` is pinned to 127.0.0.1 |
| `noteUse(target, purpose)`             | a connection a child process makes (`pg_dump`, `mysqldump`)                                                                                                                                                                                                                                                                                                                   |

## The ledger

A `LedgerSink` keeps one row per host, port, protocol, applet and source, with first seen, last used, connections made and attempts refused. The core's sink is the `egress_ledger` table, the main process's a JSON file, and tests use `memoryLedgerSink()`. `gate.ledger()` adds whether each row's own owner still has a rule. Rows hold host and port only: never a URL, path, query string, user name or password, and refusals don't either.
