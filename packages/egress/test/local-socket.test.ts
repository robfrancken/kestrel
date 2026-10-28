import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { bridgeProof, connectLocalSocket, isLocalSocketEndpoint, listenLocalSocket } from '../src';

// WP 5.18 (plan §1.2 item 3): the MCP bridge's local socket or named pipe. Never TCP: a host and port, a relative
// path or an abstract name is refused before anything listens or connects.

describe('isLocalSocketEndpoint', () => {
  it.each([
    ['/tmp/x/bridge.sock', 'linux'],
    ['/Users/me/Library/Application Support/x/mcp/bridge.sock', 'darwin'],
    ['\\\\.\\pipe\\suite-mcp-0123456789abcdef0123456789abcdef', 'win32'],
  ] as const)('%s is local on %s', (endpoint, platform) =>
    expect(isLocalSocketEndpoint(endpoint, platform)).toBe(true),
  );

  it.each([
    ['127.0.0.1:4000', 'linux'],
    ['localhost:4000', 'darwin'],
    ['4000', 'linux'],
    ['relative/bridge.sock', 'linux'],
    ['\0abstract', 'linux'],
    ['/tmp/x\0y', 'linux'],
    ['\\\\.\\pipe\\x', 'linux'],
    ['C:\\Users\\me\\bridge.sock', 'win32'],
    ['/tmp/x/bridge.sock', 'win32'],
    ['\\\\host\\pipe\\x', 'win32'],
    ['\\\\.\\pipe\\', 'win32'],
    ['\\\\.\\pipe\\a\\b', 'win32'],
    ['', 'linux'],
  ] as const)('%s is not on %s', (endpoint, platform) =>
    expect(isLocalSocketEndpoint(endpoint, platform)).toBe(false),
  );
});

describe.skipIf(process.platform === 'win32')('listenLocalSocket and connectLocalSocket', () => {
  let dir: string;
  beforeEach(() => {
    dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'egress-sock-')));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('serves a Unix socket and connects to it', async () => {
    const endpoint = path.join(dir, 'bridge.sock');
    const listener = await listenLocalSocket(endpoint, (socket) => socket.end('hi'));
    try {
      expect(listener.endpoint).toBe(endpoint);
      const socket = await connectLocalSocket(endpoint);
      const reply = await new Promise<string>((resolve, reject) => {
        let text = '';
        socket.setEncoding('utf8');
        socket.on('data', (chunk: string) => (text += chunk));
        socket.on('end', () => resolve(text));
        socket.on('error', reject);
      });
      expect(reply).toBe('hi');
    } finally {
      await listener.close();
    }
  });

  it('refuses a host and port, a relative path or an abstract name before listening', async () => {
    for (const endpoint of ['127.0.0.1:0', 'localhost:4000', 'bridge.sock', '\0abstract'])
      await expect(listenLocalSocket(endpoint, () => undefined)).rejects.toMatchObject({
        code: 'INVALID_INPUT',
      });
  });

  it('refuses the same before connecting', async () => {
    for (const endpoint of ['127.0.0.1:22', 'bridge.sock'])
      await expect(connectLocalSocket(endpoint)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });

  it('rejects when nothing listens', async () => {
    await expect(connectLocalSocket(path.join(dir, 'none.sock'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('close resolves once, and again when already closed', async () => {
    const listener = await listenLocalSocket(path.join(dir, 'b.sock'), () => undefined);
    await listener.close();
    await expect(listener.close()).resolves.toBeUndefined();
  });
});

describe('bridgeProof (WP 5.18 plan §3.1.2: the MCP bridge’s HMAC, shared by the core and suite-mcp)', () => {
  // A known answer, computed with OpenSSL rather than Node: bytes 0x00–0x1f as the token, 0x20–0x3f as the client's
  // nonce and 0x40–0x5f as the server's. `suite-mcp`'s copy (#425) checks the same vector.
  const hex = (from: number) => Buffer.from(Array.from({ length: 32 }, (_, i) => from + i));
  const token = hex(0x00).toString('base64url');
  const clientNonce = hex(0x20).toString('base64url');
  const serverNonce = hex(0x40).toString('base64url');
  const SERVER = '7bd56124f0c755608ad22d3770f241d01be3c39f2e0d11c8df24b3165306e616';
  const CLIENT = '80c7a53b2dfb254d462a2d8f2d0aeb69f8fdd9180ea0876bcc14a93c242e0a9b';

  it('is HMAC-SHA256(token, label ‖ Nc ‖ Ns), as base64url', () => {
    const server = bridgeProof(token, 'server', clientNonce, serverNonce);
    const client = bridgeProof(token, 'client', clientNonce, serverNonce);
    expect(Buffer.from(server, 'base64url').toString('hex')).toBe(SERVER);
    expect(Buffer.from(client, 'base64url').toString('hex')).toBe(CLIENT);
    expect(server).toBe('e9VhJPDHVWCK0i03cPJB0Bvjw58uDRHI3ySzFlMG5hY');
    expect(client).toBe('gMelOy37JU1GKi2PLQrrafj92RgOoIdrzBSpPCQuCps');
  });

  it('changes with the label and with the nonces’ order', () => {
    const server = bridgeProof(token, 'server', clientNonce, serverNonce);
    expect(bridgeProof(token, 'client', clientNonce, serverNonce)).not.toBe(server);
    expect(bridgeProof(token, 'server', serverNonce, clientNonce)).not.toBe(server);
  });
});
