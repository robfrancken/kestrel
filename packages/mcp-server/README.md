# @suite/mcp-server

`suite-mcp`: the stdio MCP server that AI coding agents' clients (Claude Code, Cursor, any MCP client) start to read what the user set up in {brand} (WP 5.18, plan `.superpowers/plans/2026-10-28-wp-5.18-mcp-server.md`). It holds no data and no credentials: every call goes to the core over the MCP bridge, a local socket or named pipe, which decides visibility, safety and limits.

```ts
import { runStdio } from '@suite/mcp-server';

await runStdio({
  argv,
  env: process.env,
  cwd: process.cwd(),
  stdin: process.stdin,
  stdout: process.stdout,
  connect,
});
```

`connect` opens the bridge's endpoint; the process entry passes egress's local-socket connector (`suite/no-raw-network` keeps `net` out of this package).

## The bridge (`bridge-client.ts`)

- **Reads `<data-dir>/mcp/bridge.json`** without following a symlink, at most 4 KiB, at every connection: the token and, on Windows, the pipe name change at every start.
- **Checks the files first.** On macOS and Linux, `bridge.json` must be ours with no group or other bits, and the socket's folder ours, a directory and `0700`. Windows reports `0o666` and uid 0 for every file, so there the checks are skipped and the per-user profile's ACL holds the files. The tests play each platform with an in-memory file system.
- **Proves the token both ways, never sending it** (plan §3.1.2). It sends a nonce; the server answers with its own and `HMAC(token, "server" ‖ Nc ‖ Ns)`. A wrong proof gets nothing more: no name, no folder. Then it proves itself with `HMAC(token, "client" ‖ Nc ‖ Ns)`, the agent's name and the folder to scope by. HMAC is HMAC-SHA256 keyed with the token's 32 bytes, over the ASCII label and the two nonces' 32 bytes each (`bridgeProof`).
- **Scope** (plan §3.1.5): the client's roots (`roots/list`), the first inside a Project; then `--project`, `CLAUDE_PROJECT_DIR` or the working directory.
- **Reconnects on the next call** after the bridge closes. It never starts the app.

## Tools and the envelope

- The five reads are listed even while the bridge can't be reached, and each call then says why. `run_write` is listed only when the bridge offers it.
- Results are text only: no `structuredContent`, no `outputSchema`.
- **Every byte from a database, or a core message that can quote one, is inside a per-result nonce envelope** (`untrusted.ts`): one JSON line with every `<` written as `<`, so nothing inside can close it. Our own lines sit outside.
- **`MCP_TOOL_CLASSES`** classifies each tool (plan §3.4.2). Its `sends` is the literal `false`, so a tool that sent data anywhere couldn't compile: results go only to the agent. What an agent reads is sent to its AI provider; the user turns on only what the agent needs.
