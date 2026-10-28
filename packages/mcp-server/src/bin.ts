import { connectLocalSocket } from '@suite/egress/local-socket';

import { runStdio } from './main';

// suite-mcp's process entry (plan §3.6): what apps/desktop/scripts/build-mcp.mjs bundles into `<exe>-mcp.js`, which an
// agent's client runs with the app's binary as Node. argv[1] is this script, where the AppImage's loader puts it too.
// stdout carries MCP and nothing else: a bad argument goes to stderr, which clients show in their logs.
runStdio({
  argv: process.argv.slice(2),
  env: process.env,
  cwd: process.cwd(),
  stdin: process.stdin,
  stdout: process.stdout,
  connect: connectLocalSocket,
}).then(
  () => process.exit(0),
  (error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  },
);
