import { createHmac } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { Duplex } from 'node:stream';

import {
  CONTRACT_VERSION,
  MCP_BRIDGE_CLIENT_LINE_MAX,
  MCP_BRIDGE_SERVER_LINE_MAX,
  MCP_CLIENTS_MAX,
} from '@suite/contracts';
import { bridgeProof } from '@suite/egress';
import { createBridgeClient, streamTransport } from '@suite/rpc';
import { describe, expect, it, vi } from 'vitest';

import { bridgeFolder } from '#core/mcp-bridge/endpoint';
import { boundedSocketTransport } from '#core/mcp-bridge/server';
import { randomSecret, readTokenFile } from '#core/mcp-bridge/token';
import { agent, connection, hello, line, link, project, rawSocket, useBridge } from './harness';

// WP 5.18 PR 2 (MCP-1, review focus 2 and 4): the bridge exists only while it is on; each side proves it holds the
// token and neither sends it; a hostile or broken peer is closed without a reply; turning it off or rotating the
// token disconnects every client.

const posix = process.platform !== 'win32';

describe('the bridge’s lifecycle', () => {
  const f = useBridge();
  const folder = () => bridgeFolder(f.dataDir);

  it('no socket and no bridge.json while off', async () => {
    await expect(f.app.mcp.status()).resolves.toMatchObject({
      enabled: false,
      listening: false,
      clients: [],
    });
    expect(existsSync(path.join(folder(), 'bridge.json'))).toBe(false);
    await f.app.mcp.setEnabled({ enabled: true });
    const { endpoint } = await readTokenFile(folder());
    if (posix) expect(existsSync(endpoint)).toBe(true);
    await expect(f.app.mcp.setEnabled({ enabled: false })).resolves.toMatchObject({
      enabled: false,
      listening: false,
    });
    expect(existsSync(path.join(folder(), 'bridge.json'))).toBe(false);
    if (posix) expect(existsSync(endpoint)).toBe(false);
    expect(readdirSync(folder())).toEqual([]);
  });

  it.skipIf(!posix)('bridge.json is 0600 and its folder 0700; the socket is 0600', async () => {
    await f.app.mcp.setEnabled({ enabled: true });
    const { endpoint, token, pid, v } = await readTokenFile(folder());
    expect({ v, pid }).toEqual({ v: 1, pid: process.pid });
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(statSync(path.join(folder(), 'bridge.json')).mode & 0o777).toBe(0o600);
    expect(statSync(folder()).mode & 0o777).toBe(0o700);
    expect(statSync(endpoint).mode & 0o777).toBe(0o600);
  });

  it('says so to every window, and stays on across a restart with a new token', async () => {
    const changed = new Promise((resolve) => {
      const off = f.app.on('mcp.changed', (status) => {
        off();
        resolve(status);
      });
    });
    await f.app.mcp.setEnabled({ enabled: true });
    await expect(changed).resolves.toMatchObject({ enabled: true, listening: true });
    const before = await readTokenFile(folder());
    f.restart({});
    await vi.waitFor(async () => expect((await f.app.mcp.status()).listening).toBe(true));
    const after = await readTokenFile(folder());
    expect(after.token).not.toBe(before.token);
  });

  it('an agent that proves itself is listed with its name, version and Project', async () => {
    await f.app.mcp.setEnabled({ enabled: true });
    const a = await agent(f, { name: 'claude\u0007-code' });
    expect(a.project).toBeNull();
    expect(a.tools).toEqual([
      'list_connections',
      'list_schemas',
      'describe_table',
      'run_query',
      'explain_query',
      'propose_connection',
    ]);
    const { clients } = await f.app.mcp.status();
    expect(clients).toEqual([
      { name: 'claude-code', version: '1.0.0', project: null, connectedAt: expect.any(String) as string },
    ]);
  });

  it('the raw token never appears in any frame, either way', async () => {
    await f.app.mcp.setEnabled({ enabled: true });
    const { token } = await readTokenFile(folder());
    const a = await agent(f);
    await a.bridge.bridge.connections();
    expect(a.sent.join('')).not.toContain(token);
    expect(a.received.join('')).not.toContain(token);
    expect(a.received.join('')).toContain('"proof"');
  });

  it('rotate disconnects clients, and the old token no longer proves', async () => {
    await f.app.mcp.setEnabled({ enabled: true });
    const a = await agent(f);
    await f.app.mcp.rotateToken();
    await a.closed;
    await expect(agent(f)).resolves.toMatchObject({ project: null });
    expect((await f.app.mcp.status()).clients).toHaveLength(1);
  });

  it('turning the bridge off disconnects every client and removes the socket and the token file', async () => {
    await f.app.mcp.setEnabled({ enabled: true });
    const a = await agent(f);
    const b = await agent(f, { name: 'cursor' });
    await f.app.mcp.setEnabled({ enabled: false });
    await Promise.all([a.closed, b.closed]);
    expect(existsSync(path.join(folder(), 'bridge.json'))).toBe(false);
  });

  // Review of #427, item 2.
  it.skipIf(!posix)('rotate disconnects clients even when the new token file can’t be written', async () => {
    await f.app.mcp.setEnabled({ enabled: true });
    const a = await agent(f);
    chmodSync(folder(), 0o500);
    try {
      await expect(f.app.mcp.rotateToken()).rejects.toMatchObject({});
    } finally {
      chmodSync(folder(), 0o700);
    }
    await a.closed;
  });

  // Review of #427, item 5: off means nothing exists, a crash's leftovers and a failed start included.
  it('a bridge.json left by a crash is removed when the core starts with the bridge off', () => {
    mkdirSync(folder(), { recursive: true });
    writeFileSync(path.join(folder(), 'bridge.json'), '{}');
    f.restart({});
    expect(existsSync(path.join(folder(), 'bridge.json'))).toBe(false);
  });

  it.skipIf(!posix)('a start that fails leaves no bridge.json, and the switch off', async () => {
    mkdirSync(folder(), { recursive: true, mode: 0o700 });
    // Not a socket, so the stale-socket check refuses to start.
    writeFileSync(path.join(folder(), 'bridge.sock'), 'x');
    writeFileSync(path.join(folder(), 'bridge.json'), '{}');
    await expect(f.app.mcp.setEnabled({ enabled: true })).rejects.toMatchObject({ code: 'IO_ERROR' });
    expect(existsSync(path.join(folder(), 'bridge.json'))).toBe(false);
    expect((await f.app.mcp.status()).enabled).toBe(false);
  });

  // Review of #427, item 8.
  it('an agent’s name and version lose control and format characters', async () => {
    await f.app.mcp.setEnabled({ enabled: true });
    await agent(f, { name: 'cl\u202eau\u200bde', version: '1.\u00072\ufeff.0' });
    expect((await f.app.mcp.status()).clients).toMatchObject([{ name: 'claude', version: '1.2.0' }]);
  });
});

describe('a hostile or broken peer is closed without a reply', () => {
  const f = useBridge({ handshakeMs: 300 });

  it('a wrong client proof closes the socket; hello’s proof is HMAC(token, server‖Nc‖Ns)', async () => {
    await f.app.mcp.setEnabled({ enabled: true });
    const { token } = await readTokenFile(bridgeFolder(f.dataDir));
    const raw = await rawSocket(f);
    const nc = randomSecret();
    raw.socket.write(line(hello(CONTRACT_VERSION)));
    raw.socket.write(line({ t: 'req', id: 1, method: 'bridge.hello', params: { nonce: nc } }));
    await vi.waitFor(() => expect(raw.received.join('')).toContain('"id":1'));
    const reply = raw.received
      .join('')
      .split('\n')
      .filter(Boolean)
      .map((text) => JSON.parse(text) as { t: string; result?: { nonce: string; proof: string } })
      .find((message) => message.t === 'res');
    const ns = reply?.result?.nonce ?? '';
    expect(reply?.result?.proof).toBe(bridgeProof(token, 'server', nc, ns));
    const before = raw.received.join('').length;
    raw.socket.write(
      line({
        t: 'req',
        id: 2,
        method: 'bridge.prove',
        params: {
          proof: bridgeProof(token, 'server', nc, ns),
          client: { name: 'x', version: null },
          root: null,
        },
      }),
    );
    await raw.closed;
    expect(raw.received.join('').length).toBe(before);
    expect((await f.app.mcp.status()).clients).toEqual([]);
  });

  it('a call before prove closes the socket without a reply', async () => {
    await f.app.mcp.setEnabled({ enabled: true });
    for (const method of ['bridge.connections', 'bridge.prove', 'no.such.method']) {
      const raw = await rawSocket(f);
      raw.socket.write(line(hello(CONTRACT_VERSION)));
      raw.socket.write(line({ t: 'req', id: 1, method, params: {} }));
      await raw.closed;
      expect(raw.received.join(''), method).not.toContain('"t":"res"');
    }
  });

  it('a second hello closes the socket', async () => {
    await f.app.mcp.setEnabled({ enabled: true });
    const raw = await rawSocket(f);
    raw.socket.write(line(hello(CONTRACT_VERSION)));
    raw.socket.write(line({ t: 'req', id: 1, method: 'bridge.hello', params: { nonce: randomSecret() } }));
    raw.socket.write(line({ t: 'req', id: 2, method: 'bridge.hello', params: { nonce: randomSecret() } }));
    await raw.closed;
    expect(raw.received.join('')).not.toContain('"id":2');
  });

  // Review of #427, item 4: a bridge client has no window, whatever rpc's hello says.
  it('a client that names a window in its hello is closed without a reply', async () => {
    await f.app.mcp.setEnabled({ enabled: true });
    const raw = await rawSocket(f);
    raw.socket.write(line({ ...hello(CONTRACT_VERSION), windowId: 'w1' }));
    raw.socket.write(line({ t: 'req', id: 1, method: 'bridge.hello', params: { nonce: randomSecret() } }));
    await raw.closed;
    expect(raw.received.join('')).not.toContain('"t":"res"');
  });

  it('no hello within the handshake time closes the socket', async () => {
    await f.app.mcp.setEnabled({ enabled: true });
    const raw = await rawSocket(f);
    await raw.closed;
    expect(raw.received).toEqual([]);
  });

  it('a line over 1 MiB closes the socket', async () => {
    await f.app.mcp.setEnabled({ enabled: true });
    const raw = await rawSocket(f);
    raw.socket.write('x'.repeat(2 * 1024 * 1024));
    await raw.closed;
    expect(raw.received).toEqual([]);
  });
});

// Review of #427, item 1: only proven agents take the slots, so connections that never prove can't keep agents out.
describe('client slots', () => {
  const f = useBridge();

  it(`unproven connections have ${MCP_CLIENTS_MAX} slots of their own, and a new one drops the oldest`, async () => {
    await f.app.mcp.setEnabled({ enabled: true });
    const idle = [];
    for (let i = 0; i < MCP_CLIENTS_MAX; i++) idle.push(await rawSocket(f));
    await expect(agent(f)).resolves.toMatchObject({ project: null });
    await idle[0]!.closed;
    expect((await f.app.mcp.status()).clients).toHaveLength(1);
  });

  it(`an agent past the ${MCP_CLIENTS_MAX}th proven one is closed at prove`, async () => {
    await f.app.mcp.setEnabled({ enabled: true });
    for (let i = 0; i < MCP_CLIENTS_MAX; i++) await agent(f, { name: `agent-${i}` });
    await expect(agent(f, { name: 'one-more' })).rejects.toMatchObject({});
    const { clients } = await f.app.mcp.status();
    expect(clients).toHaveLength(MCP_CLIENTS_MAX);
    expect(clients.map((c) => c.name)).not.toContain('one-more');
  });
});

// Review of #427, item 7: replies the peer doesn't read pile up in memory; past the cap the client is closed.
describe('backpressure', () => {
  /** A socket whose peer never reads: every write stays buffered. */
  const stuckSocket = () => {
    const socket = new Duplex({ read: () => undefined, write: () => undefined });
    return socket;
  };

  it('closes the client once the socket holds more than its cap unsent', () => {
    const socket = stuckSocket();
    const transport = boundedSocketTransport(socket, 1024);
    let closed = false;
    transport.onClose?.(() => (closed = true));
    for (let i = 0; i < 20 && !closed; i++)
      transport.send({ t: 'res', id: i, ok: true, result: 'x'.repeat(200) });
    expect(closed).toBe(true);
    expect(socket.destroyed).toBe(true);
  });
});

describe('results', () => {
  const f = useBridge({
    handlers: {
      'bridge.connections': () =>
        [
          {
            id: 'c1',
            name: 'shop',
            engine: 'postgres',
            environment: { tag: 'local', key: null, name: null },
            project: null,
            writes: false,
            password: 'hunter2-secret',
          },
        ] as never,
    },
  });

  it('are checked against the contract: a field nobody allow-listed never reaches the agent', async () => {
    await f.app.mcp.setEnabled({ enabled: true });
    const a = await agent(f);
    await expect(a.bridge.bridge.connections()).rejects.toMatchObject({ code: 'INTERNAL' });
    expect(a.received.join('')).not.toContain('hunter2-secret');
  });
});

describe('what suite-mcp (WP 5.18 PR 4, #425) expects, byte for byte', () => {
  const f = useBridge();

  /** PR 4's reader (bridge-client.ts's BridgeFileSchema, a strict object), restated so a change on either side fails. */
  function parseAsPr4(text: string): { v: 1; endpoint: string; token: string; pid: number } {
    const file = JSON.parse(text) as Record<string, unknown>;
    expect(Object.keys(file).sort()).toEqual(['endpoint', 'pid', 'token', 'v']);
    expect(file['v']).toBe(1);
    expect(typeof file['endpoint'] === 'string' && file['endpoint'].length > 0).toBe(true);
    expect(file['token']).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(Number.isInteger(file['pid']) && (file['pid'] as number) > 0).toBe(true);
    return file as { v: 1; endpoint: string; token: string; pid: number };
  }

  /** PR 4's proof, built here on its own: HMAC-SHA256 keyed with the token's bytes, over the ASCII label, Nc, Ns. */
  const pr4Proof = (token: string, label: string, clientNonce: string, serverNonce: string): string =>
    createHmac('sha256', Buffer.from(token, 'base64url'))
      .update(label)
      .update(Buffer.from(clientNonce, 'base64url'))
      .update(Buffer.from(serverNonce, 'base64url'))
      .digest('base64url');

  /** Hello, then prove with `clientLabel`; the server's proof must match PR 4's with `serverLabel`. */
  async function handshake(clientLabel: string) {
    const parsed = parseAsPr4(readFileSync(path.join(bridgeFolder(f.dataDir), 'bridge.json'), 'utf8'));
    const raw = await rawSocket(f);
    const bridge = createBridgeClient(
      streamTransport(raw.socket, {
        maxInboundBytes: MCP_BRIDGE_SERVER_LINE_MAX,
        maxOutboundBytes: MCP_BRIDGE_CLIENT_LINE_MAX,
      }),
    );
    const nc = randomSecret();
    const reply = await bridge.bridge.hello({ nonce: nc });
    const serverProof = reply.proof;
    const proved = bridge.bridge.prove({
      proof: pr4Proof(parsed.token, clientLabel, nc, reply.nonce),
      client: { name: 'pr4', version: null },
      root: null,
    });
    return { serverProof, expected: pr4Proof(parsed.token, 'server', nc, reply.nonce), proved, raw };
  }

  it('bridge.json parses with PR 4’s strict schema, and the server’s proof is PR 4’s', async () => {
    await f.app.mcp.setEnabled({ enabled: true });
    const { serverProof, expected, proved } = await handshake('client');
    expect(serverProof).toBe(expected);
    await expect(proved).resolves.toMatchObject({ project: null });
  });

  it('a proof with the labels swapped is refused, and the socket closes without a reply', async () => {
    await f.app.mcp.setEnabled({ enabled: true });
    const { proved, raw } = await handshake('server');
    await raw.closed;
    await expect(proved).rejects.toMatchObject({ code: 'CORE_RESTARTED' });
    expect((await f.app.mcp.status()).clients).toEqual([]);
  });
});

// Follow-up to #435: a client's Project comes from the folder it gave at prove, and is found again whenever Projects
// change. Only a client whose Project is now another one is disconnected, so it proves again in its new scope.
describe('a client’s Project when Projects change', () => {
  const f = useBridge();

  it('a new Project around an agent’s folder disconnects that agent only', async () => {
    await f.app.mcp.setEnabled({ enabled: true });
    const shop = await project(f, 'shop');
    const inShop = await agent(f, { root: shop.root });
    const blog = path.join(f.root, 'blog');
    mkdirSync(blog);
    const outside = await agent(f, { name: 'cursor', root: blog });
    expect(outside.project).toBeNull();
    await project(f, 'blog');
    await outside.closed;
    await expect(inShop.bridge.bridge.connections()).resolves.toEqual([]);
    expect((await f.app.mcp.status()).clients.map((c) => [c.name, c.project?.id])).toEqual([
      ['claude-code', shop.id],
    ]);
  });

  it('removing an agent’s Project disconnects that agent; a link or a rename disconnects none', async () => {
    await f.app.mcp.setEnabled({ enabled: true });
    const shop = await project(f, 'shop');
    const blog = await project(f, 'blog');
    const inShop = await agent(f, { root: shop.root });
    const inBlog = await agent(f, { name: 'cursor', root: blog.root });
    await link(f, shop.id, 'local', await connection(f, 'shop-dev'));
    await f.app.projects.update({ projectId: shop.id, patch: { name: 'Shop' } });
    await f.app.projects.remove({ projectId: blog.id });
    await inBlog.closed;
    await expect(inShop.bridge.bridge.connections()).resolves.toHaveLength(1);
    // The renamed Project is the same one: the client's listing takes its new name.
    expect((await f.app.mcp.status()).clients.map((c) => [c.name, c.project])).toEqual([
      ['claude-code', { id: shop.id, name: 'Shop' }],
    ]);
  });
});
