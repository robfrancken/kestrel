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
- **Loopback** (`localhost`, 127.0.0.0/8, `::1`) is always allowed and not listed. `loopback: 'listed'` (test builds only) lists it too. Listeners bind 127.0.0.1 only: use `listenLoopback`. The one exception is the `*.localhost` router below, which binds `[::1]` as well.

## Connecting

| Method                                 | For                                                                                                                                                                                                                                                                                                                                                                           |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `connectTcp(target, purpose, signal?)` | a connected socket: SSH's first hop (`protocol: 'ssh'`)                                                                                                                                                                                                                                                                                                                       |
| `socket(purpose)`                      | an unconnected socket whose `connect()` checks first: `ConnectParams.socketFactory` for pg and mysql2                                                                                                                                                                                                                                                                         |
| `connectTls(target, options, purpose)` | a direct TLS connection                                                                                                                                                                                                                                                                                                                                                       |
| `fetch(url, init, purpose)`            | https requests; each redirect hop (at most 5) is checked and recorded before it's followed, and credential headers are dropped on a change of origin. A hop to loopback after one that isn't is refused, and so is a redirect that would take the body to another origin. Only `method`, `headers`, `body` and `signal` are passed on, and `localhost` is pinned to 127.0.0.1 |
| `noteUse(target, purpose)`             | a connection a child process makes (`pg_dump`, `mysqldump`)                                                                                                                                                                                                                                                                                                                   |

## The `*.localhost` router

The sites applet's reverse proxy (sites design §7.2): `http://<slug>.localhost:<port>` reaches a running site on `127.0.0.1`. The core starts it on a worker thread with `startLoopbackRouter({ port, pages })` (the app builds `router-worker.js` from `src/router/worker.ts`) and hands it the routes with `setRoutes`; `listenLoopbackHttp` is the same listener in the calling thread.

- **Binding:** `127.0.0.1` and `[::1]` on one port. A taken port (or one that needs admin rights) rejects with `IO_ERROR` `routerPortInUse`.
- **Routing:** only by `Host`, which must be a known `*.localhost` name on the router's own port; anything else gets the localised `unknown` page (404), so DNS rebinding reaches nothing. The upstream is always `127.0.0.1:<the route's port>`: absolute-form and asterisk-form targets get 400, `CONNECT` 405, and upgrades other than WebSocket 400. A WebSocket's bytes reach the site only after it answers 101. It can't become an open proxy.
- **Headers:** `Host` is kept. Hop-by-hop headers and those `Connection` names are dropped (never `Host` or `Content-Length`), and so is every `Forwarded` and `X-Forwarded-*` header the client sent, before the router sets its own. A client header with `_` in its name is dropped too, as nginx does (PHP reads `X_Forwarded_For` as `X-Forwarded-For`), and so is `Proxy` (httpoxy).
- **Limits:** headers 16 KiB (431), URLs 8 KiB (414), 30 s to send the headers, 120 s idle, 512 connections, 5 s to reach the site (then 504; a refusal is 502). Bodies stream with backpressure and are never buffered.
- **Pages:** static HTML with `default-src 'none'`, from text the core localised. They never echo the `Host` or list other sites. The router logs nothing about requests.

`resolvesToLoopback(name)` asks the system resolver whether a `*.localhost` name reaches loopback (one lookup, 2 s); it refuses any other name. The recorder (`./testing`) treats such lookups as loopback queries.

## The review window's proxy

`startBrowseProxy({ gate })` (review Phase 3 plan §3.1.4) is the HTTP proxy every review window's page goes through. The core starts it with the first window and gives each window `open({ id, username, password, loopback })`; main points the window's session at it, and answers its Basic challenge with those credentials.

- **Loopback:** only the window's own `host:port` origins (`*.localhost` and the sites router's `*.test` names pinned to 127.0.0.1, `::1` however it is spelt), never one in `refusedOrigins` (the dev server), which is refused at every loopback name and address at its port. An absolute-form request is forwarded with `Host` set to the authority it checked, never the client's, and hop-by-hop headers dropped.
- **Anything else:** https only (CONNECT), allowed by the window's own rules (`gate.checkOwn`, source `{ kind: 'reviewWindow', id }`): another owner's rule never covers a page. The proxy resolves a name itself and refuses it when any address is loopback, private, CGNAT, ULA, link-local or reserved (DNS rebinding), then connects to the address it checked. An IP literal may name a LAN host, never a link-local, cloud metadata (`fd00:ec2::254`, `100.100.100.200`), unspecified or reserved one. An IPv6 address that carries an IPv4 one (mapped, compatible, translated, NAT64, 6to4) is judged as that address.
- **Races:** a lookup holds one of the window's sockets, and the window and its own rule are checked again once it answers, so a window closed or a rule revoked meanwhile reaches nothing.
- **A hostile upstream:** a status outside 100–599, or a header Node can't send, is a 502, never a thrown error.
- **Limits:** request targets parsed strictly (400 otherwise), 256 upstream connections per window (503), 5 minutes idle, every connection destroyed when its window closes. It logs nothing about a request; `onBlocked` tells the core what a page was refused.
- **Main's filter** judges the same way with `isLoopbackHost`, `originKey`, `originKeys` and `originRefuser`, which `@suite/egress` exports for it.

## The ledger

A `LedgerSink` keeps one row per host, port, protocol, applet and source, with first seen, last used, connections made and attempts refused. The core's sink is the `egress_ledger` table, the main process's a JSON file, and tests use `memoryLedgerSink()`. `gate.ledger()` adds whether each row's own owner still has a rule. Rows hold host and port only: never a URL, path, query string, user name or password, and refusals don't either.
