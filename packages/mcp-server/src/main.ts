import type { Readable, Writable } from 'node:stream';

import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { ByteStreamLike } from '@suite/rpc';

import { fallbackRoot, parseArgs } from './args';
import { createBridge } from './bridge-client';
import { nodeFiles, type LocalFiles } from './files';
import { createSuiteMcpServer } from './server';

export interface StdioOptions {
  /** The arguments after the script: `--data-dir <path> [--project <path>]`. */
  argv: readonly string[];
  env: Readonly<Record<string, string | undefined>>;
  cwd: string;
  stdin: Readable;
  stdout: Writable;
  /** Opens the bridge's socket or pipe; the process entry passes egress's local-socket connector. */
  connect: (endpoint: string) => Promise<ByteStreamLike>;
  platform?: NodeJS.Platform;
  uid?: number | null;
  files?: LocalFiles;
}

/**
 * `suite-mcp`: an MCP server on stdin and stdout for the agent's client (plan §3.6). It resolves when stdin ends or the
 * client closes, and rejects at once on bad arguments.
 */
export async function runStdio(options: StdioOptions): Promise<void> {
  const platform = options.platform ?? process.platform;
  const args = parseArgs(options.argv, options.cwd, platform);
  const bridge = createBridge({
    dataDir: args.dataDir,
    platform,
    uid: options.uid !== undefined ? options.uid : (process.getuid?.() ?? null),
    files: options.files ?? nodeFiles,
    connect: options.connect,
  });
  const server = createSuiteMcpServer({ bridge, fallbackRoot: fallbackRoot(args, options.env, options.cwd) });
  const closed = new Promise<void>((resolve) => {
    server.onclose = resolve;
  });
  // The stdio transport doesn't watch for the end of stdin: the client went away.
  options.stdin.once('end', () => {
    void server.close();
  });
  await server.connect(new StdioServerTransport(options.stdin, options.stdout));
  await closed;
  bridge.close();
}
