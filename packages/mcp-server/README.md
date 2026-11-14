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

## The process entry and its bundle

`src/bin.ts` is the process entry: it calls `runStdio` with the process's streams and `connectLocalSocket` from `@suite/egress`, and writes a bad argument to stderr, never stdout. `apps/desktop/scripts/build-mcp.mjs` bundles it into one CommonJS file, `apps/desktop/out/mcp/<exe>-mcp.js`, with the SDK, zod and ajv inside, after `electron-vite build` in the desktop's `build` and `package*` scripts. The build fails if express, hono or jose (the SDK's HTTP and OAuth dependencies) get into the bundle. electron-builder ships it as `<resources>/mcp/`.

A client runs it with the app's own binary as Node: `ELECTRON_RUN_AS_NODE=1 <binary> <resources>/mcp/<exe>-mcp.js --data-dir <data folder>`. The AppImage runs a short `-e` loader instead, which finds the script next to the mounted binary. `apps/desktop/src/main/mcp-launcher.ts` works out the command per OS and install, and the core builds Settings → Agents' setup snippets from it (`core/src/mcp-bridge/snippets.ts`).

## The bridge (`bridge-client.ts`)

- **Reads `<data-dir>/mcp/bridge.json`** without following a symlink, at most 4 KiB, at every connection: the token and, on Windows, the pipe name change at every start.
- **Checks the files first.** On macOS and Linux, `bridge.json` must be ours with no group or other bits, and the socket's folder ours, a directory and `0700`. Windows reports `0o666` and uid 0 for every file, so there the checks are skipped and the per-user profile's ACL holds the files. The tests play each platform with an in-memory file system.
- **Proves the token both ways, never sending it** (plan §3.1.2). It sends a nonce; the server answers with its own and `HMAC(token, "server" ‖ Nc ‖ Ns)`. A wrong proof gets nothing more: no name, no folder. Then it proves itself with `HMAC(token, "client" ‖ Nc ‖ Ns)`, the agent's name and the folder to scope by. HMAC is HMAC-SHA256 keyed with the token's 32 bytes, over the ASCII label and the two nonces' 32 bytes each (`bridgeProof`, which `@suite/egress` holds for the core and this package alike).
- **Scope** (plan §3.1.5): the client's roots (`roots/list`), the first inside a Project; then `--project`, `CLAUDE_PROJECT_DIR` or the working directory.
- **Reconnects on the next call** after the bridge closes. It never starts the app.

## Tools and the envelope

- The five reads are listed even while the bridge can't be reached, and each call then says why. `run_write` is listed only when the bridge offers it.
- `run_write` runs one INSERT, UPDATE, DELETE, MERGE or REPLACE, in a transaction of its own that the core commits only if the user didn't turn writes off while it ran and the write changed at most the agent settings' row limit (`mcp.writeRowsMax`, 1,000 by default). A write whose database doesn't say how many rows it changed is rolled back too. The core's checks read the statement, not what the database does because of it: triggers, user functions, and postgres_fdw or FEDERATED tables the statement touches run whatever the database defines, on the database's own terms. Turn writes on only for a database whose triggers and functions you know.
- `list_findings` and `get_finding` (`tools/review.ts`, plan §3.5.1) are listed only when the user turned findings on and the agent's folder is in a Project. They read; nothing here posts or resolves a finding. `get_finding` adds a finding's captured requests, diff and screenshot only when `include` asks, and says what was left out. A screenshot is an image block after a line that says it can show text written by others.
- `list_requests` and `get_request` (`tools/sites.ts`, plan §3.5.2) are listed only when the user turned captured requests on and the agent's folder is in a Project. They read the requests captured from the Project's local sites; a share's visitors' requests are never among them. `list_requests` pages with `cursor`; `get_request` says which parts were cut short.
- `list_deploys` (`tools/deploy.ts`, plan §3.5.3) is listed only when the user turned deploy history on and the agent's folder is in a Project. It reads the Project's deploys and rollbacks as this computer recorded them: no logs, no Server paths or names, no error text, and no call connects to a Server (Q8).
- `monitor_list_servers`, `monitor_list_alerts`, `monitor_list_error_groups` and `monitor_search_logs` (`tools/monitor.ts`, server observability) are listed only when the user turned on `mcp.monitor` on this computer and the agent's folder is in a Project. They read the watched servers linked to that Project, their alerts, error groups and log lines, as this computer stored them: allow-listed fields of what the app shows, the text redacted as it was stored, with no hosts, logins, paths or log sources. No call connects to a server. `monitor_search_logs` pages with `cursor`, and a page that would pass the bridge's line ends early and says so.
- Results are text only: no `structuredContent`, no `outputSchema`.
- **Every byte from a database, or a core message that can quote one, is inside a per-result nonce envelope** (`untrusted.ts`): one JSON line with every `<` written as `<`, so nothing inside can close it. Our own lines sit outside.
- **`MCP_TOOL_CLASSES`** classifies each tool (plan §3.4.2). Its `sends` is the literal `false`: a tool declares that its results go only to the agent. What keeps it true is the lint and the egress test: `suite/no-raw-network` keeps `net`, `http` and the like out of this package, `suite/boundaries` keeps `node:child_process` and the `fs` write APIs out (`tools/eslint-plugin/src/policy.js`), and `test/egress` fails on a TCP destination the egress ledger doesn't list. What an agent reads is sent to its AI provider; the user turns on only what the agent needs.
- **Results are checked** against the contract's strict schemas (`validateResults`): a field nobody allow-listed, or a cell past `MCP_CELL_MAX`, fails the call, and the error names zod paths, never values. Each result carries at most 2 MiB of data after escaping; the rest is cut, and a line says so.
