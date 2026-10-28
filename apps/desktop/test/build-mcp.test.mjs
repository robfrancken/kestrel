import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { listenLocalSocket } from '@suite/egress';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import brandFile from '@suite/brand/brand.json' with { type: 'json' };

import { buildMcp, forbiddenModules, MCP_SCRIPT } from '../scripts/build-mcp.mjs';

// WP 5.18 plan §3.6 (MCP-7): suite-mcp's bundle. It holds none of what the SDK brings for HTTP and OAuth (express,
// hono, jose), and it answers MCP over stdio, reaching the bridge through egress's local-socket connector.

describe('forbiddenModules', () => {
  it('names express, hono and jose wherever pnpm put them, and nothing else', () => {
    const forbidden = [
      '/r/node_modules/.pnpm/express@5.1.0/node_modules/express/lib/express.js',
      '/r/node_modules/.pnpm/hono@4.9.0/node_modules/hono/dist/index.js',
      '/r/node_modules/.pnpm/@hono+node-server@1.19.0/node_modules/@hono/node-server/dist/index.js',
      'C:\\r\\node_modules\\jose\\dist\\node\\cjs\\index.js',
    ];
    const allowed = [
      '/r/node_modules/.pnpm/zod@4.1.0/node_modules/zod/index.js',
      '/r/node_modules/@modelcontextprotocol/sdk/dist/esm/server/stdio.js',
      '/r/packages/mcp-server/src/express-like-name.ts',
    ];
    expect(forbiddenModules([...allowed, ...forbidden])).toEqual(forbidden);
  });
});

/** Sends JSON-RPC lines to the server's stdin and reads its answers by id. */
function stdioPeer(child) {
  let buffer = '';
  const answers = new Map();
  const waiting = new Map();
  child.stdout.on('data', (chunk) => {
    buffer += chunk.toString('utf8');
    let at;
    while ((at = buffer.indexOf('\n')) !== -1) {
      const message = JSON.parse(buffer.slice(0, at));
      buffer = buffer.slice(at + 1);
      if (message.id === undefined) continue;
      const resolve = waiting.get(message.id);
      if (resolve) resolve(message);
      else answers.set(message.id, message);
    }
  });
  const send = (message) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  return {
    send,
    request(id, method, params) {
      send({ id, method, params });
      return answers.has(id)
        ? Promise.resolve(answers.get(id))
        : new Promise((resolve) => waiting.set(id, resolve));
    },
  };
}

describe('the MCP bundle', () => {
  let root;
  let script;
  beforeAll(async () => {
    root = mkdtempSync(path.join(process.platform === 'win32' ? tmpdir() : '/tmp', 'mcpbuild-'));
    script = await buildMcp({ outDir: path.join(root, 'out') });
  }, 180_000);
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it('is one file, named after the executable', () => {
    expect(MCP_SCRIPT).toBe(`${brandFile.executableName}-mcp.js`);
    expect(path.basename(script)).toBe(MCP_SCRIPT);
    expect(readdirSync(path.dirname(script))).toEqual([MCP_SCRIPT]);
  });

  it('answers initialize over stdio, and reaches the bridge’s socket through egress', async () => {
    // A bridge.json naming a socket that accepts and hangs up: a server that can't prove the token.
    const dataDir = path.join(root, 'data');
    const folder = path.join(dataDir, 'mcp');
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    const endpoint =
      process.platform === 'win32'
        ? `\\\\.\\pipe\\mcpbuild-${randomBytes(8).toString('hex')}`
        : path.join(folder, 'bridge.sock');
    const reached = [];
    const listener = await listenLocalSocket(endpoint, (socket) => {
      reached.push(endpoint);
      socket.destroy();
    });
    writeFileSync(
      path.join(folder, 'bridge.json'),
      JSON.stringify({ v: 1, endpoint, token: randomBytes(32).toString('base64url'), pid: process.pid }),
      { mode: 0o600 },
    );

    const child = spawn(process.execPath, [script, '--data-dir', dataDir], {
      stdio: ['pipe', 'pipe', 'pipe'],
      cwd: root,
    });
    const exited = new Promise((resolve) => child.once('exit', resolve));
    try {
      const peer = stdioPeer(child);
      const init = await peer.request(1, 'initialize', {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'build-test', version: '1.0.0' },
      });
      expect(init.result.serverInfo.name).toBe(brandFile.executableName);
      peer.send({ method: 'notifications/initialized' });
      const tools = await peer.request(2, 'tools/list', {});
      expect(tools.result.tools.map((tool) => tool.name)).toContain('run_query');
      const call = await peer.request(3, 'tools/call', { name: 'list_connections', arguments: {} });
      expect(call.result.isError).toBe(true);
      expect(reached.length).toBeGreaterThan(0);
      child.stdin.end();
      await expect(exited).resolves.toBe(0);
    } finally {
      child.kill();
      await listener.close();
    }
  }, 60_000);
});
