# The MCP harness

`pnpm test:mcp` runs {brand}'s MCP server end to end (WP 5.18, acceptance 2 and 3): an MCP client from the SDK, `suite-mcp`'s server (`@suite/mcp-server`), the bridge's real Unix socket or named pipe, and the real core (the contract suite's core target) with SQLite databases in a temporary folder. Only the stdio between the client and `suite-mcp` is in memory. It needs no Docker and no network.

```bash
pnpm test:mcp
```

`harness.ts` sets up each case: a Project with a local and a production environment, `shop-local` (opted in), `shop-quiet` (linked, not opted in) and `shop-live` (production, opted in by name), and the bridge on. `h.agent({ name, root })` connects an agent whose folder is `root`.

The spec that drives `suite-mcp` as a real client process, over stdio from the app's own launcher, is `e2e/specs/mcp.spec.ts`. It runs with the daily e2e run on `dev`.
