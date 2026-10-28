import { randomBytes } from 'node:crypto';
import { posix } from 'node:path';

import { bridgeProof } from '@suite/egress';
import { describe, expect, it } from 'vitest';

import { BridgeUnavailable, createBridge, type BridgeScope } from '../src/bridge-client';

import {
  ALL_TOOLS,
  fakeBridge,
  proofOf,
  READ_TOOLS,
  type FakeBridge,
  type FakePlatform,
} from './fake-bridge';
import { byteStreamPair } from './streams';

const SCOPE: BridgeScope = { client: { name: 'claude-code', version: '2.1.0' }, roots: ['/work/shop'] };

function bridgeFor(fake: FakeBridge, scope: BridgeScope = SCOPE, handshakeMs?: number) {
  const bridge = createBridge({
    dataDir: fake.dataDir,
    platform: fake.platform,
    uid: fake.uid,
    files: fake.files,
    connect: fake.connect,
    ...(handshakeMs === undefined ? {} : { handshakeMs }),
  });
  bridge.setScope(scope);
  return bridge;
}

async function reasonOf(promise: Promise<unknown>): Promise<string> {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(BridgeUnavailable);
  return (error as BridgeUnavailable).reason;
}

const connections = (bridge: ReturnType<typeof bridgeFor>) =>
  bridge.use((client) => client.bridge.connections());

describe('bridgeProof', () => {
  it('is HMAC-SHA256 keyed with the token over the label, the client nonce and the server nonce', () => {
    const [token, nc, ns] = Array.from({ length: 3 }, () => randomBytes(32).toString('base64url')) as [
      string,
      string,
      string,
    ];
    expect(bridgeProof(token, 'server', nc, ns)).toBe(proofOf(token, 'server', nc, ns));
    expect(bridgeProof(token, 'client', nc, ns)).toBe(proofOf(token, 'client', nc, ns));
    expect(bridgeProof(token, 'client', nc, ns)).not.toBe(bridgeProof(token, 'server', nc, ns));
  });

  // Review of #425, item 2: the known answer posted on #425 (da9adf4f), worked out with openssl rather than with this
  // code. The proof is @suite/egress's since #427's follow-ups, whose own test pins the same vector, as 02 §5.ap does.
  it('matches the known answer', () => {
    const b64url = (hex: string) => Buffer.from(hex, 'hex').toString('base64url');
    const hex = (proof: string) => Buffer.from(proof, 'base64url').toString('hex');
    const token = b64url('000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f');
    const nc = b64url('202122232425262728292a2b2c2d2e2f303132333435363738393a3b3c3d3e3f');
    const ns = b64url('404142434445464748494a4b4c4d4e4f505152535455565758595a5b5c5d5e5f');
    const server = bridgeProof(token, 'server', nc, ns);
    const client = bridgeProof(token, 'client', nc, ns);
    expect(server).toBe('e9VhJPDHVWCK0i03cPJB0Bvjw58uDRHI3ySzFlMG5hY');
    expect(hex(server)).toBe('7bd56124f0c755608ad22d3770f241d01be3c39f2e0d11c8df24b3165306e616');
    expect(client).toBe('gMelOy37JU1GKi2PLQrrafj92RgOoIdrzBSpPCQuCps');
    expect(hex(client)).toBe('80c7a53b2dfb254d462a2d8f2d0aeb69f8fdd9180ea0876bcc14a93c242e0a9b');
  });
});

// Plan §3.1.2 and review focus 2: a proof both ways, and the token never crosses the socket.
describe('the handshake', () => {
  it('checks the server proof, then proves itself with its name and root', async () => {
    const fake = fakeBridge({ handlers: { 'bridge.connections': () => [] } });
    const bridge = bridgeFor(fake);
    await expect(connections(bridge)).resolves.toEqual([]);
    expect(fake.state.proves).toEqual([
      { root: '/work/shop', client: { name: 'claude-code', version: '2.1.0' } },
    ]);
    expect(fake.state.calls).toEqual(['bridge.connections']);
    bridge.close();
  });

  it('the raw token never appears in any frame', async () => {
    const fake = fakeBridge({ handlers: { 'bridge.connections': () => [] } });
    const bridge = bridgeFor(fake);
    await connections(bridge);
    expect(fake.state.frames.length).toBeGreaterThan(4);
    expect(fake.state.frames.join('\n')).not.toContain(fake.token);
    bridge.close();
  });

  it('a server with a wrong proof gets nothing after hello', async () => {
    const fake = fakeBridge({ impostor: true });
    const bridge = bridgeFor(fake);
    expect(await reasonOf(connections(bridge))).toBe('impostor');
    expect(fake.state.afterImpostorHello).toEqual([]);
    const sent = fake.state.frames.join('\n');
    expect(sent).not.toContain('bridge.prove');
    expect(sent).not.toContain('/work/shop');
    expect(sent).not.toContain('claude-code');
  });

  it('a stale token file looks like an impostor: nothing is sent after hello', async () => {
    const fake = fakeBridge();
    const stale = JSON.stringify({
      v: 1,
      endpoint: fake.endpoint,
      token: randomBytes(32).toString('base64url'),
      pid: 1,
    });
    fake.files.entries.set(posix.join(fake.folder, 'bridge.json'), fake.fileEntry(stale));
    expect(await reasonOf(connections(bridgeFor(fake)))).toBe('impostor');
    expect(fake.state.frames.join('\n')).not.toContain('bridge.prove');
  });

  it('a server that closes after the proof rejected it', async () => {
    const fake = fakeBridge({ closeOnProve: true });
    expect(await reasonOf(connections(bridgeFor(fake)))).toBe('rejected');
  });

  it('a server that never answers times out', async () => {
    const fake = fakeBridge();
    const bridge = createBridge({
      dataDir: fake.dataDir,
      platform: fake.platform,
      uid: fake.uid,
      files: fake.files,
      // Nobody at the other end: not even rpc's hello comes back.
      connect: () => Promise.resolve(byteStreamPair().client),
      handshakeMs: 50,
    });
    bridge.setScope(SCOPE);
    expect(await reasonOf(connections(bridge))).toBe('timeout');
  });

  it('a connect that never completes times out too', async () => {
    const fake = fakeBridge();
    const bridge = createBridge({
      dataDir: fake.dataDir,
      platform: fake.platform,
      uid: fake.uid,
      files: fake.files,
      connect: () => new Promise<never>(() => undefined),
      handshakeMs: 50,
    });
    bridge.setScope(SCOPE);
    expect(await reasonOf(connections(bridge))).toBe('timeout');
  });

  it('the first root inside a Project wins', async () => {
    const fake = fakeBridge({
      projectFor: (root) => (root === '/work/shop' ? { id: 'p1', name: 'Shop' } : null),
    });
    const bridge = bridgeFor(fake, { ...SCOPE, roots: ['/elsewhere', '/work/shop', '/third'] });
    await bridge.tools();
    expect(fake.state.proves.map((prove) => prove.root)).toEqual(['/elsewhere', '/work/shop']);
    bridge.close();
  });

  it('a root prove would refuse (a network share) is skipped', async () => {
    const fake = fakeBridge();
    const bridge = bridgeFor(fake, { ...SCOPE, roots: ['//server/share', '/work/shop'] });
    await bridge.tools();
    const shares = bridgeFor(fake, { ...SCOPE, roots: ['//server/share'] });
    await shares.tools();
    expect(fake.state.proves.map((prove) => prove.root)).toEqual(['/work/shop', null]);
    bridge.close();
    shares.close();
  });

  it('with no root inside a Project, the last one stands', async () => {
    const fake = fakeBridge();
    const bridge = bridgeFor(fake, { ...SCOPE, roots: ['/a', '/b'] });
    expect(await bridge.tools()).toEqual(READ_TOOLS);
    expect(fake.state.proves.map((prove) => prove.root)).toEqual(['/a', '/b']);
    bridge.close();
  });
});

// Plan §3.1.1 and §4.1 row 7: mode and owner checks run only on macOS and Linux; Windows reports 0o666 and uid 0.
describe('the token file and the endpoint folder', () => {
  const posixPlatforms: FakePlatform[] = ['linux', 'darwin'];
  const file = (fake: FakeBridge) => posix.join(fake.folder, 'bridge.json');

  it.each(posixPlatforms)('bridge.json with group bits is refused on %s', async (platform) => {
    const fake = fakeBridge({ platform });
    const entry = fake.files.entries.get(file(fake));
    fake.files.entries.set(file(fake), { ...entry!, mode: 0o640 });
    expect(await reasonOf(connections(bridgeFor(fake)))).toBe('badFiles');
    expect(fake.state.connections).toBe(0);
  });

  it('bridge.json is accepted on win32, where every file reports 0o666 and uid 0', async () => {
    const fake = fakeBridge({ platform: 'win32', handlers: { 'bridge.connections': () => [] } });
    await expect(connections(bridgeFor(fake))).resolves.toEqual([]);
  });

  it.each(posixPlatforms)('bridge.json owned by another user is refused on %s', async (platform) => {
    const fake = fakeBridge({ platform });
    const entry = fake.files.entries.get(file(fake));
    fake.files.entries.set(file(fake), { ...entry!, uid: 0 });
    expect(await reasonOf(connections(bridgeFor(fake)))).toBe('badFiles');
  });

  it.each(posixPlatforms)('the endpoint folder must be ours and 0700 on %s', async (platform) => {
    for (const change of [{ mode: 0o755 }, { uid: 0 }, { kind: 'symlink' as const }]) {
      const fake = fakeBridge({ platform });
      const entry = fake.files.entries.get(fake.folder);
      fake.files.entries.set(fake.folder, { ...entry!, ...change });
      expect(await reasonOf(connections(bridgeFor(fake))), JSON.stringify(change)).toBe('badFiles');
      expect(fake.state.connections).toBe(0);
    }
  });

  it('a symlinked, oversized or malformed bridge.json is refused', async () => {
    const cases = [
      (fake: FakeBridge) => ({ ...fake.files.entries.get(file(fake))!, kind: 'symlink' as const }),
      (fake: FakeBridge) => fake.fileEntry(`{"v":1,"pad":"${'x'.repeat(5000)}"}`),
      (fake: FakeBridge) => fake.fileEntry('not json'),
      (fake: FakeBridge) =>
        fake.fileEntry(JSON.stringify({ v: 2, endpoint: fake.endpoint, token: fake.token, pid: 1 })),
    ];
    for (const entry of cases) {
      const fake = fakeBridge();
      fake.files.entries.set(file(fake), entry(fake));
      expect(await reasonOf(connections(bridgeFor(fake)))).toBe('badFiles');
    }
  });

  it('a Windows bridge.json must name a pipe, and a POSIX one a socket path', async () => {
    const windows = fakeBridge({ platform: 'win32' });
    const winFile = String.raw`C:\Users\dev\AppData\Roaming\suite\mcp\bridge.json`;
    windows.files.entries.set(
      winFile,
      windows.fileEntry(JSON.stringify({ v: 1, endpoint: 'C:\\x.sock', token: windows.token, pid: 1 })),
    );
    expect(await reasonOf(connections(bridgeFor(windows)))).toBe('badFiles');

    const mac = fakeBridge();
    mac.files.entries.set(
      file(mac),
      mac.fileEntry(JSON.stringify({ v: 1, endpoint: '\\\\.\\pipe\\x', token: mac.token, pid: 1 })),
    );
    expect(await reasonOf(connections(bridgeFor(mac)))).toBe('badFiles');
  });
});

describe('availability', () => {
  it('a missing bridge.json means the bridge is off', async () => {
    const fake = fakeBridge();
    fake.files.entries.delete(posix.join(fake.folder, 'bridge.json'));
    const bridge = bridgeFor(fake);
    expect(await reasonOf(connections(bridge))).toBe('off');
    expect(await bridge.tools()).toBeNull();
  });

  it('a refused endpoint means the app is not running', async () => {
    const bridge = bridgeFor(fakeBridge({ refuse: true }));
    expect(await reasonOf(connections(bridge))).toBe('notRunning');
    expect(await bridge.tools()).toBeNull();
  });

  it('bridge.changed updates the tools and tells the listener', async () => {
    const fake = fakeBridge();
    const bridge = bridgeFor(fake);
    expect(await bridge.tools()).toEqual(READ_TOOLS);
    const changed = new Promise<void>((resolve) => bridge.onToolsChanged(resolve));
    fake.change(ALL_TOOLS);
    await changed;
    expect(await bridge.tools()).toEqual(ALL_TOOLS);
    bridge.close();
  });

  it('reconnects on the next call after the bridge closes, and says so', async () => {
    const fake = fakeBridge({ handlers: { 'bridge.connections': () => [] } });
    const bridge = bridgeFor(fake);
    await connections(bridge);
    const changed = new Promise<void>((resolve) => bridge.onToolsChanged(resolve));
    fake.server.close();
    await changed;
    await connections(bridge);
    expect(fake.state.connections).toBe(2);
    bridge.close();
  });

  it('a new scope closes the live connection, and the next call proves with it', async () => {
    const fake = fakeBridge();
    const bridge = bridgeFor(fake);
    await bridge.tools();
    bridge.setScope({ ...SCOPE, roots: ['/work/other'] });
    await bridge.tools();
    expect(fake.state.proves.map((prove) => prove.root)).toEqual(['/work/shop', '/work/other']);
    bridge.close();
  });
});

// Review of #425, item 1: a probe saw a password field and a 100 KB cell reach the agent. Results are checked against
// the contract's strict schemas, and a failure names zod paths only, never a value.
describe('results from the core', () => {
  const SECRET = 'hunter2-not-for-agents';
  const ROWS = {
    columns: [{ name: 'id', type: 'int4' }],
    rows: [[1]],
    truncated: { rows: false, bytes: false, cells: 0 },
    ms: 1,
  };

  it.each([
    ['a field nobody allow-listed', { ...ROWS, password: SECRET }, /password/],
    ['a cell over MCP_CELL_MAX', { ...ROWS, rows: [[SECRET + 'x'.repeat(100 * 1024)]] }, /^rows\.0\.0: /],
  ])('%s is an error with zod paths only', async (_name, result, path) => {
    const fake = fakeBridge({ handlers: { 'bridge.runQuery': () => result } });
    const bridge = bridgeFor(fake);
    const error = await bridge
      .use((client) => client.bridge.runQuery({ connectionId: 'c1', sql: 'SELECT 1' }))
      .then(
        () => null,
        (caught: unknown) => caught as { code: string; message: string; detail?: string },
      );
    expect(error).toMatchObject({ code: 'INTERNAL', message: 'Invalid result from bridge.runQuery' });
    expect(error?.detail).toMatch(path);
    expect(`${error?.message} ${error?.detail}`).not.toContain(SECRET);
    bridge.close();
  });
});

describe('unexpected errors', () => {
  it('reach the agent as fixed text only', async () => {
    const fake = fakeBridge();
    const bridge = createBridge({
      dataDir: fake.dataDir,
      platform: fake.platform,
      uid: fake.uid,
      files: fake.files,
      connect: () => {
        throw new Error('EACCES /Users/dev/private/bridge.sock');
      },
    });
    bridge.setScope(SCOPE);
    const error = await bridge.tools().then(
      () => null,
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe('The agent bridge failed unexpectedly.');
    bridge.close();
  });
});
