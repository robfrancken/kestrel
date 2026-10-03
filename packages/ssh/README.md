# @freetable/ssh

SSH tunnels, `~/.ssh/config` resolution and known-hosts checks for the core (spec 02 §6.5, 01 §4.8). Runs in the core process.

**Status:** WP 0.2 ships the API with stubs. `listConfigHosts` and `readOpenSshKnownHosts` resolve to `[]`; `openTunnel`, `resolveHops`, `matchKnownHost` and `fingerprintSha256` fail with `UNSUPPORTED`. WP 1.5 implements them behind the same signatures.

## Public API

| Export                                                      | What it does                                                                      |
| ----------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `openTunnel(options: SshTunnelOptions): Promise<SshTunnel>` | Opens a chain of 1–5 hops and a local forward on `127.0.0.1`                      |
| `resolveHops(hops, { configPath? })`                        | Applies `~/.ssh/config` (with `Include`), expands `ProxyJump`, fills defaults     |
| `listConfigHosts({ configPath? })`                          | Host aliases from the user's ssh config                                           |
| `readOpenSshKnownHosts({ path? })`                          | Entries from `~/.ssh/known_hosts`, including hashed ones                          |
| `matchKnownHost(entries, host, port, keyType, keyBase64)`   | `'match'`, `'mismatch'`, `'revoked'` or `'unknown'`                               |
| `fingerprintSha256(keyBase64)`                              | `'SHA256:…'`, as OpenSSH prints it                                                |
| Types                                                       | `ResolvedSshHop`, `SshEvent`, `SshTunnelOptions`, `SshTunnel`, `OpenSshKnownHost` |
