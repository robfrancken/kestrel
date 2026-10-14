# @suite/ssh

SSH tunnels, `~/.ssh/config` resolution and known-hosts checks for the core (spec 02 §6.5, 01 §4.8). Runs in the core process. Implemented in WP 1.5 behind the API that WP 0.2 froze.

## Public API

| Export                                                      | What it does                                                                         |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `openTunnel(options: SshTunnelOptions): Promise<SshTunnel>` | Opens a chain of 1–5 hops and a local forward on `127.0.0.1`, shared by every socket |
| `resolveHops(hops, { configPath? })`                        | Applies `~/.ssh/config` (with `Include`), expands `ProxyJump`, fills defaults        |
| `listConfigHosts({ configPath? })`                          | Every concrete `Host` alias with its resolved fields (for autocomplete)              |
| `readOpenSshKnownHosts({ path? })`                          | Entries from `~/.ssh/known_hosts`, including hashed ones; never written              |
| `matchKnownHost(entries, host, port, keyType, keyBase64)`   | `'match'`, `'mismatch'`, `'revoked'` or `'unknown'`                                  |
| `fingerprintSha256(keyBase64)`                              | `'SHA256:…'`, as `ssh-keygen -l` prints it                                           |
| Types                                                       | `ResolvedSshHop`, `SshEvent`, `SshTunnelOptions`, `SshTunnel`, `OpenSshKnownHost`    |

Hop numbers in callbacks and events are 0-based indexes into `options.hops`; messages say "hop 1", "hop 2"….

## ssh config

`resolveHops` reads the config with the `ssh-config` parser and evaluates it itself, the way `ssh(1)` does: blocks in order, the first value obtained for each option wins, `IdentityFile` accumulates. Values set on a hop override the config.

| Directive                                            | Support                                                                                                |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `Host` patterns (`*`, `?`, `!`, lists)               | Yes, matched against the alias as given                                                                |
| `Match host / originalhost / user / localuser / all` | Yes. Other criteria never match                                                                        |
| `Match exec`                                         | Never run. `SSH_CONFIG_ERROR` only when the rest of the block would apply to a hop                     |
| `Include`                                            | Yes, relative to `~/.ssh`, with globs; inside a `Host`/`Match` block it is conditional                 |
| `HostName`, `User`, `Port`                           | Yes (`%h` in `HostName`)                                                                               |
| `IdentityFile`                                       | Yes, with `~`, `%d`, `%u`, `%h`, `%r`, `%p`, `%n`, `%%`                                                |
| `IdentityAgent`                                      | Yes (`none` disables the agent)                                                                        |
| `ProxyJump`                                          | Yes, for the first hop: chains expand recursively, loops and chains over 5 hops are `SSH_CONFIG_ERROR` |
| `ProxyCommand`                                       | No: `SSH_CONFIG_ERROR` only for a hop that uses it                                                     |

Defaults: the OS user, port 22, and the key files `~/.ssh/id_ed25519`, `id_ecdsa`, `id_rsa` (appended for `auto`, used for `key` when nothing else names a key).

## Authentication

| Method                | Notes                                                                                                                                                                                                                                                                |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `password`            | `getSecret(hop, 'password')`, requested only when the password is about to be sent                                                                                                                                                                                   |
| `key`                 | OpenSSH, PEM and PPK v2 (RSA) files; ed25519, ECDSA, RSA. Encrypted keys ask `getSecret(hop, 'passphrase')`, once more after a wrong passphrase; the passphrase buffer is zeroed after use. PuTTY PPK v3 keys are not readable by `ssh2`: convert them with PuTTYgen |
| `agent`               | The detected agent (below)                                                                                                                                                                                                                                           |
| `keyboardInteractive` | Every server round goes to `keyboardInteractive(hop, request)`; `null` answers nothing                                                                                                                                                                               |
| `auto`                | Like OpenSSH: agent → key files → keyboard-interactive → password, skipping methods the server does not offer and asking for each secret only when its method is tried                                                                                               |

`SSH_AUTH_FAILED` names the hop and lists the methods tried. Agent forwarding is never enabled.

### Agents

- macOS and Linux: `SSH_AUTH_SOCK`.
- Windows, in this order: `SSH_AUTH_SOCK` when set; the Windows OpenSSH agent service's pipe (`\\.\pipe\openssh-ssh-agent`); Pageant (detected by its `pageant.*` pipe, PuTTY 0.75+). Windows detection is unit-tested only; check it by hand on Windows.

## Tunnels

- Hop 1 connects over the socket the caller's `openSocket(target, signal)` makes: the core's egress gate (suite principles §3.2), so the ledger lists the first hop. Hop _n_ connects over a `forwardOut` channel from hop _n−1_, and every accepted local socket becomes a `forwardOut` from the last hop to the target: the chain opens no socket of its own. `openSocket` is called again on each reconnect; it's aborted after `readyTimeoutMs`, and a refusal is `SSH_CONNECT_FAILED` naming the hop, with the refusal's code in `data.cause`.
- The local end listens on `127.0.0.1` only, through `@suite/egress`'s `listenLoopback`.
- `verifyHostKey` is called for every hop, mid-handshake, before any authentication. `reject` aborts with `SSH_HOST_KEY_UNKNOWN`; a `SuiteError` the callback throws (such as `SSH_HOST_KEY_MISMATCH`) is passed through. Keep `readyTimeoutMs` generous (60 s) so a user reading a prompt does not time out.
- Before resolving, `openTunnel` checks that the last hop can reach the target: a refused forward is `SSH_TUNNEL_FAILED`. An unreachable hop is `SSH_CONNECT_FAILED`, naming it.
- Keepalive comes from the options. When a hop drops: `dropped`, then `reconnecting` (backoff 1 s doubling to 30 s, up to 20 % shorter at random) until the chain is back (`reconnected`). The local port stays the same; sockets in flight are reset; new sockets wait up to `readyTimeoutMs`. A reconnect that fails for a reason retrying cannot fix (authentication, host key) closes the tunnel.
- `close()` or aborting `signal` tears everything down and emits `closed` once.
- `debug` events are redacted: every secret handed out by `getSecret` or answered to `keyboardInteractive`, private key blocks, and `password=`-style assignments.

## Tests

- Unit: `pnpm vitest run packages/ssh`.
- Docker (`pnpm test:env:up` first): `pnpm test:integration packages/ssh`. The host-key test swaps `bastion-b`'s key and puts the original back; the reconnect tests drop their own connection through a local TCP proxy instead of restarting a shared bastion.
- Benchmark: `SUITE_BENCH=1 pnpm test:integration packages/ssh/test/throughput.integration.test.ts --silent=false`.
