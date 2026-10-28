import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { brand } from '@suite/brand';
import { bridgeProof, listenLocalSocket } from '@suite/egress';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { bridgeEndpoint, clearStaleSocket, privateFolder, type HostFacts } from '#core/mcp-bridge/endpoint';
import { readTokenFile, sameProof, writeTokenFile } from '#core/mcp-bridge/token';

// WP 5.18 plan §3.1.1: the bridge's folder is the guard, checked with lstat (ours, a directory, 0700) before listen;
// the socket's own 0600 is a second layer. Mode and owner checks run only on macOS and Linux: Windows reports 0o666
// and uid 0 for every file, and there the pipe's proof and the profile's ACL are the guards (Q13).

const posix = process.platform !== 'win32';
const uid = posix ? process.getuid!() : 0;
const mode = (file: string): number => statSync(file).mode & 0o777;

let root: string;
const host = (patch: Partial<HostFacts> = {}): HostFacts => ({
  platform: process.platform === 'darwin' ? 'darwin' : 'linux',
  uid,
  tmpdir: root,
  runtimeDir: null,
  ...patch,
});

beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), 'mcp-ep-')));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe.skipIf(!posix)('privateFolder', () => {
  it('creates the folder 0700', async () => {
    const folder = path.join(root, 'mcp');
    await privateFolder(folder, host());
    expect(mode(folder)).toBe(0o700);
  });

  it('chmods back a folder of ours with group or other bits', async () => {
    const folder = path.join(root, 'mcp');
    mkdirSync(folder);
    chmodSync(folder, 0o755);
    await privateFolder(folder, host());
    expect(mode(folder)).toBe(0o700);
  });

  it('refuses a folder that isn’t ours, a symlink and a file', async () => {
    const folder = path.join(root, 'mcp');
    mkdirSync(folder, { mode: 0o700 });
    await expect(privateFolder(folder, host({ uid: uid + 1 }))).rejects.toMatchObject({ code: 'IO_ERROR' });
    const link = path.join(root, 'link');
    symlinkSync(folder, link);
    await expect(privateFolder(link, host())).rejects.toMatchObject({ code: 'IO_ERROR' });
    const file = path.join(root, 'file');
    writeFileSync(file, '');
    await expect(privateFolder(file, host())).rejects.toMatchObject({ code: 'IO_ERROR' });
  });

  it('skips the checks with a win32 platform fake, which reports 0o666 and uid 0 for everything', async () => {
    const folder = path.join(root, 'mcp');
    mkdirSync(folder);
    chmodSync(folder, 0o777);
    await expect(privateFolder(folder, host({ platform: 'win32', uid: uid + 1 }))).resolves.toBeUndefined();
    expect(mode(folder)).toBe(0o777);
  });
});

describe('bridgeEndpoint', () => {
  it.skipIf(!posix)('is bridge.sock inside <dataDir>/mcp, a folder checked before listen', async () => {
    const dataDir = path.join(root, 'data');
    mkdirSync(dataDir);
    const endpoint = await bridgeEndpoint(dataDir, host());
    expect(endpoint).toBe(path.join(dataDir, 'mcp', 'bridge.sock'));
    expect(mode(path.join(dataDir, 'mcp'))).toBe(0o700);
  });

  it('is a new random pipe on Windows', async () => {
    const dataDir = path.join(root, 'data');
    const facts = host({ platform: 'win32' });
    const a = await bridgeEndpoint(dataDir, facts);
    const b = await bridgeEndpoint(dataDir, facts);
    expect(a).toMatch(new RegExp(`^\\\\\\\\\\.\\\\pipe\\\\${brand.executableName}-mcp-[0-9a-f]{32}$`));
    expect(a).not.toBe(b);
  });

  describe.skipIf(!posix)('when <dataDir>/mcp/bridge.sock is too long for a socket', () => {
    // A short folder stands for the system's tmpdir, as macOS's per-user one and Linux's /tmp are.
    let short: string;
    beforeEach(() => {
      short = realpathSync(mkdtempSync('/tmp/mcp-'));
    });
    afterEach(() => rmSync(short, { recursive: true, force: true }));

    const longDataDir = (): string => {
      const dataDir = path.join(root, 'd'.repeat(120));
      mkdirSync(dataDir);
      return dataDir;
    };
    const hashOf = (dataDir: string): string =>
      createHash('sha256').update(dataDir).digest('hex').slice(0, 12);

    it('the long-path fallback is ours and 0700', async () => {
      const dataDir = longDataDir();
      const endpoint = await bridgeEndpoint(dataDir, host({ tmpdir: short }));
      expect(endpoint).toBe(
        path.join(short, `${brand.executableName}-mcp-${uid}-${hashOf(dataDir)}`, 'bridge.sock'),
      );
      expect(Buffer.byteLength(endpoint)).toBeLessThanOrEqual(103);
      expect(mode(path.dirname(endpoint))).toBe(0o700);
      expect(mode(path.join(dataDir, 'mcp'))).toBe(0o700);
      // Someone else's folder in a shared /tmp is refused, not used.
      chmodSync(path.dirname(endpoint), 0o777);
      await expect(bridgeEndpoint(dataDir, host({ tmpdir: short, uid: uid + 1 }))).rejects.toMatchObject({
        code: 'IO_ERROR',
      });
      expect(mode(path.dirname(endpoint))).toBe(0o777);
    });

    it('on Linux it goes to XDG_RUNTIME_DIR when that folder is ours and 0700', async () => {
      const dataDir = longDataDir();
      const runtimeDir = path.join(short, 'run');
      mkdirSync(runtimeDir, { mode: 0o700 });
      const facts = host({ platform: 'linux', tmpdir: short, runtimeDir });
      await expect(bridgeEndpoint(dataDir, facts)).resolves.toBe(
        path.join(runtimeDir, `${brand.executableName}-mcp-${hashOf(dataDir)}.sock`),
      );
      chmodSync(runtimeDir, 0o755);
      await expect(bridgeEndpoint(dataDir, facts)).resolves.toBe(
        path.join(short, `${brand.executableName}-mcp-${uid}-${hashOf(dataDir)}`, 'bridge.sock'),
      );
      expect(mode(runtimeDir)).toBe(0o755);
    });
  });
});

describe.skipIf(!posix)('clearStaleSocket', () => {
  /** A socket file nobody listens on, as a crash leaves it: bound elsewhere, moved into place, then closed. */
  async function staleSocket(endpoint: string): Promise<void> {
    const live = path.join(root, 'live.sock');
    const listener = await listenLocalSocket(live, () => undefined);
    renameSync(live, endpoint);
    await listener.close();
  }

  it('a stale socket we own is replaced; a file that is not a socket is refused', async () => {
    const endpoint = path.join(root, 'bridge.sock');
    await staleSocket(endpoint);
    expect(lstatSync(endpoint).isSocket()).toBe(true);
    await clearStaleSocket(endpoint, host());
    expect(existsSync(endpoint)).toBe(false);

    const file = path.join(root, 'not-a-socket');
    writeFileSync(file, 'x');
    await expect(clearStaleSocket(file, host())).rejects.toMatchObject({ code: 'IO_ERROR' });
    expect(existsSync(file)).toBe(true);
    await expect(clearStaleSocket(path.join(root, 'none.sock'), host())).resolves.toBeUndefined();
  });

  it('refuses a socket that isn’t ours', async () => {
    const endpoint = path.join(root, 'bridge.sock');
    await staleSocket(endpoint);
    await expect(clearStaleSocket(endpoint, host({ uid: uid + 1 }))).rejects.toMatchObject({
      code: 'IO_ERROR',
    });
    expect(existsSync(endpoint)).toBe(true);
  });
});

describe('the token file and the proofs', () => {
  it.skipIf(!posix)('bridge.json is 0600, written whole, and read back', async () => {
    const folder = path.join(root, 'mcp');
    await privateFolder(folder, host());
    const file = { v: 1 as const, endpoint: path.join(folder, 'bridge.sock'), token: 'T'.repeat(43), pid: 7 };
    await writeTokenFile(folder, file);
    expect(mode(path.join(folder, 'bridge.json'))).toBe(0o600);
    expect(await readTokenFile(folder)).toEqual(file);
  });

  it('checks a proof in constant time, refusing one of another length', () => {
    const token = Buffer.alloc(32, 1).toString('base64url');
    const nc = Buffer.alloc(32, 2).toString('base64url');
    const ns = Buffer.alloc(32, 3).toString('base64url');
    const server = bridgeProof(token, 'server', nc, ns);
    expect(server).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(bridgeProof(token, 'client', nc, ns)).not.toBe(server);
    expect(bridgeProof(token, 'server', ns, nc)).not.toBe(server);
    expect(sameProof(server, bridgeProof(token, 'server', nc, ns))).toBe(true);
    expect(sameProof(server, server.slice(1))).toBe(false);
  });
});
