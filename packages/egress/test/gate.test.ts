import net from 'node:net';
import tls from 'node:tls';

import { brand } from '@suite/brand';
import { isSuiteError, type EgressPurpose, type EgressSource } from '@suite/contracts';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

import { createEgressGate, listenLoopback, memoryLedgerSink, type EgressGate } from '../src';

// The egress gate (suite principles §3.2): nothing reaches a host no rule allows, and every use is in the ledger.

const owner: EgressSource = { kind: 'connection', id: 'c1' };
const purpose: EgressPurpose = { applet: 'database', reason: 'database', source: owner };
const target = { host: 'db.example.com', port: 5432 };

let connectSpy: MockInstance<net.Socket['connect']>;
let clock: Date;
const now = () => clock;

beforeEach(() => {
  clock = new Date('2026-10-14T12:00:00.000Z');
  // Real connects only to loopback test servers: anything else "connects" at once without touching the network.
  const { value: realConnect } = Object.getOwnPropertyDescriptor(net.Socket.prototype, 'connect') as {
    value: (this: net.Socket, ...args: unknown[]) => net.Socket;
  };
  connectSpy = vi.spyOn(net.Socket.prototype, 'connect').mockImplementation(function (
    this: net.Socket,
    ...args: unknown[]
  ) {
    const [first, second] = args;
    const host = typeof first === 'object' && first !== null ? (first as { host?: string }).host : second;
    if (host === '127.0.0.1' || host === 'localhost') {
      return realConnect.apply(this, args);
    }
    process.nextTick(() => this.emit('connect'));
    return this;
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

const newGate = (options: Partial<Parameters<typeof createEgressGate>[0]> = {}) => {
  const sink = memoryLedgerSink();
  const onDenied = vi.fn();
  const gate = createEgressGate({ sink, now, onDenied, ...options });
  return { gate, sink, onDenied };
};

const denial = async (promise: Promise<unknown>) => {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(isSuiteError(error)).toBe(true);
  return error as { code: string; message: string; hint?: string; retryable: boolean; data?: unknown };
};

const rowFor = (gate: EgressGate, host: string) => gate.ledger().find((row) => row.host === host);

describe('a host no rule allows', () => {
  it('is refused with EGRESS_DENIED, recorded as blocked, and never connected', async () => {
    const { gate, onDenied } = newGate();
    const error = await denial(gate.connectTcp(target, purpose));
    expect(error).toMatchObject({
      code: 'EGRESS_DENIED',
      retryable: false,
      data: { host: 'db.example.com', port: 5432, applet: 'database', reason: 'database' },
    });
    expect(error.message).toBe(
      `${brand.name} blocked a connection to db.example.com:5432 that nothing you configured needs`,
    );
    expect(error.hint).toBe(`Settings → Network shows what ${brand.name} connects to`);
    expect(connectSpy).not.toHaveBeenCalled();
    expect(rowFor(gate, 'db.example.com')).toMatchObject({
      port: 5432,
      protocol: 'tcp',
      count: 0,
      blocked: 1,
      allowed: false,
      sourceName: null,
      source: owner,
    });
    expect(onDenied).toHaveBeenCalledWith({
      host: 'db.example.com',
      port: 5432,
      applet: 'database',
      reason: 'database',
      purpose,
    });
  });

  it('brackets an IPv6 host in the message', async () => {
    const { gate } = newGate();
    const error = await denial(gate.connectTcp({ host: '2001:db8::1', port: 5432 }, purpose));
    expect(error.message).toContain('[2001:db8::1]:5432');
  });

  it('adds each refusal to the same row', async () => {
    const { gate } = newGate();
    await denial(gate.connectTcp(target, purpose));
    await denial(gate.connectTcp(target, purpose));
    expect(gate.ledger()).toHaveLength(1);
    expect(rowFor(gate, 'db.example.com')).toMatchObject({ blocked: 2, count: 0 });
  });

  it('is refused by check() and isAllowed() says so', () => {
    const { gate } = newGate();
    expect(gate.isAllowed({ ...target, protocol: 'tcp' })).toBe(false);
    expect(() => gate.check({ ...target, protocol: 'tcp' }, purpose)).toThrow(
      expect.objectContaining({ code: 'EGRESS_DENIED' }),
    );
  });

  it('is refused on a gated socket as an error event, without a connect', async () => {
    const { gate } = newGate();
    const socket = gate.socket(purpose);
    const error = await new Promise<unknown>((resolve) => {
      socket.once('error', resolve);
      socket.connect(target.port, target.host);
    });
    expect(error).toMatchObject({ code: 'EGRESS_DENIED', data: { host: 'db.example.com', port: 5432 } });
    expect(socket.destroyed).toBe(true);
    // The gated socket's own connect ran; Node's never did.
    expect(connectSpy).not.toHaveBeenCalled();
  });

  it('is refused by noteUse', () => {
    const { gate } = newGate();
    expect(() => gate.noteUse({ ...target, protocol: 'tcp' }, purpose)).toThrow(
      expect.objectContaining({ code: 'EGRESS_DENIED' }),
    );
    expect(rowFor(gate, 'db.example.com')).toMatchObject({ blocked: 1 });
  });
});

describe('a host a rule allows', () => {
  it('connects through connectTcp and is counted', async () => {
    const { gate, onDenied } = newGate();
    gate.allowFor(owner, [{ host: 'DB.example.com', port: 5432, protocol: 'tcp' }], {
      applet: 'database',
      reason: 'database',
    });
    const socket = await gate.connectTcp(target, purpose);
    socket.destroy();
    expect(connectSpy).toHaveBeenCalledTimes(1);
    expect(rowFor(gate, 'db.example.com')).toMatchObject({
      count: 1,
      blocked: 0,
      allowed: true,
      firstSeen: '2026-10-14T12:00:00.000Z',
      lastUsed: '2026-10-14T12:00:00.000Z',
    });
    clock = new Date('2026-10-14T13:00:00.000Z');
    (await gate.connectTcp(target, purpose)).destroy();
    expect(rowFor(gate, 'db.example.com')).toMatchObject({
      count: 2,
      firstSeen: '2026-10-14T12:00:00.000Z',
      lastUsed: '2026-10-14T13:00:00.000Z',
    });
    expect(onDenied).not.toHaveBeenCalled();
  });

  it('records an SSH hop under the ssh protocol', async () => {
    const { gate } = newGate();
    gate.allowFor(owner, [{ host: 'bastion.example.com', port: 22, protocol: 'ssh' }], {
      applet: 'database',
      reason: 'ssh',
    });
    (await gate.connectTcp({ host: 'bastion.example.com', port: 22, protocol: 'ssh' }, purpose)).destroy();
    expect(rowFor(gate, 'bastion.example.com')).toMatchObject({ protocol: 'ssh', count: 1 });
  });

  it('connects a gated socket when its connect() is called, with the port and host given', async () => {
    const { gate } = newGate();
    gate.allow({ host: 'db.example.com', port: 5432, protocol: 'tcp', purpose });
    const socket = gate.socket(purpose);
    await new Promise<void>((resolve) => {
      socket.once('connect', () => resolve());
      socket.connect(5432, 'db.example.com');
    });
    socket.destroy();
    expect(connectSpy).toHaveBeenCalledTimes(1);
    expect(connectSpy.mock.contexts[0]).toBe(socket);
    expect(rowFor(gate, 'db.example.com')).toMatchObject({ count: 1 });
  });

  it('takes connect() options objects and numeric-string ports on a gated socket', async () => {
    const { gate } = newGate();
    gate.allow({ host: 'db.example.com', port: 3306, protocol: 'tcp', purpose });
    const socket = gate.socket(purpose);
    await new Promise<void>((resolve) => {
      socket.once('connect', () => resolve());
      socket.connect({ host: 'db.example.com', port: '3306' as unknown as number });
    });
    socket.destroy();
    expect(rowFor(gate, 'db.example.com')).toMatchObject({ port: 3306, count: 1 });
  });

  it.each([
    ['port 0', [0, 'unlisted.example.com']],
    ['no port', [{ host: 'unlisted.example.com' }]],
    ['a port out of range', [70_000, 'unlisted.example.com']],
  ])('refuses %s on a gated socket without a lookup or a connect', async (_name, args) => {
    const { gate } = newGate();
    const socket = gate.socket(purpose);
    const error = await new Promise<unknown>((resolve) => {
      socket.once('error', resolve);
      (socket.connect as (...a: unknown[]) => net.Socket)(...(args as unknown[]));
    });
    expect(error).toMatchObject({ code: 'INTERNAL' });
    expect(connectSpy).not.toHaveBeenCalled();
  });

  it('refuses a Unix socket path on a gated socket', async () => {
    const { gate } = newGate();
    const socket = gate.socket(purpose);
    const error = await new Promise<unknown>((resolve) => {
      socket.once('error', resolve);
      socket.connect('/tmp/.s.PGSQL.5432');
    });
    expect(error).toMatchObject({ code: 'INTERNAL' });
    expect(connectSpy).not.toHaveBeenCalled();
  });

  it('counts a child process’s connection through noteUse', () => {
    const { gate } = newGate();
    gate.allow({ host: 'db.example.com', port: 5432, protocol: 'tcp', purpose });
    gate.noteUse({ ...target, protocol: 'tcp' }, { ...purpose, reason: 'backup' });
    expect(rowFor(gate, 'db.example.com')).toMatchObject({ count: 1, reason: 'backup' });
    expect(connectSpy).not.toHaveBeenCalled();
  });

  it('cancels connectTcp through its signal', async () => {
    const { gate } = newGate();
    gate.allow({ host: 'db.example.com', port: 5432, protocol: 'tcp', purpose });
    connectSpy.mockImplementation(function (this: net.Socket) {
      return this; // never connects
    });
    const controller = new AbortController();
    const pending = gate.connectTcp(target, purpose, controller.signal);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ code: 'CANCELLED' });
  });

  it('rejects connectTcp with the network error when the connect fails', async () => {
    const { gate } = newGate();
    const listener = await listenLoopback(() => undefined);
    const { port } = listener;
    await listener.close();
    await expect(gate.connectTcp({ host: '127.0.0.1', port }, purpose)).rejects.toMatchObject({
      code: 'ECONNREFUSED',
    });
  });
});

describe('connectTls', () => {
  it('needs a tls rule: a tcp rule does not cover it', async () => {
    const { gate } = newGate();
    const tlsConnect = vi.spyOn(tls, 'connect');
    gate.allow({ host: 'db.example.com', port: 5432, protocol: 'tcp', purpose });
    await expect(gate.connectTls(target, {}, purpose)).rejects.toMatchObject({ code: 'EGRESS_DENIED' });
    expect(tlsConnect).not.toHaveBeenCalled();
  });

  it('connects with the host as the server name under a tls rule', async () => {
    const { gate } = newGate();
    const secure = new tls.TLSSocket(new net.Socket());
    const tlsConnect = vi.spyOn(tls, 'connect').mockImplementation(() => {
      process.nextTick(() => secure.emit('secureConnect'));
      return secure;
    });
    gate.allow({ host: 'db.example.com', port: 5432, protocol: 'tls', purpose });
    await expect(gate.connectTls(target, { rejectUnauthorized: true }, purpose)).resolves.toBe(secure);
    expect(tlsConnect).toHaveBeenCalledWith(
      expect.objectContaining({
        host: 'db.example.com',
        port: 5432,
        servername: 'db.example.com',
        rejectUnauthorized: true,
      }),
    );
    expect(rowFor(gate, 'db.example.com')).toMatchObject({ protocol: 'tls', count: 1 });
    secure.destroy();
  });
});

describe('revocation and expiry', () => {
  const allowOwner = (gate: EgressGate, host = 'db.example.com') =>
    gate.allowFor(owner, [{ host, port: 5432, protocol: 'tcp' }], { applet: 'database', reason: 'database' });

  it('refuses a revoked owner’s host, and its row is no longer allowed', async () => {
    const { gate } = newGate();
    allowOwner(gate);
    (await gate.connectTcp(target, purpose)).destroy();
    gate.revokeOwner(owner);
    expect(rowFor(gate, 'db.example.com')).toMatchObject({ count: 1, allowed: false });
    await denial(gate.connectTcp(target, purpose));
    expect(rowFor(gate, 'db.example.com')).toMatchObject({ count: 1, blocked: 1, allowed: false });
  });

  it('replaces an owner’s rules when its host changes', async () => {
    const { gate } = newGate();
    allowOwner(gate, 'old.example.com');
    (await gate.connectTcp({ host: 'old.example.com', port: 5432 }, purpose)).destroy();
    allowOwner(gate, 'new.example.com');
    expect(rowFor(gate, 'old.example.com')).toMatchObject({ allowed: false });
    await denial(gate.connectTcp({ host: 'old.example.com', port: 5432 }, purpose));
    (await gate.connectTcp({ host: 'new.example.com', port: 5432 }, purpose)).destroy();
  });

  it('never touches another owner’s rule for the same host', async () => {
    const { gate } = newGate();
    const other: EgressSource = { kind: 'server', id: 's1' };
    allowOwner(gate);
    gate.allowFor(other, [{ host: 'db.example.com', port: 5432, protocol: 'tcp' }], {
      applet: 'shell',
      reason: 'server',
    });
    gate.revokeOwner(owner);
    const otherPurpose: EgressPurpose = { applet: 'shell', reason: 'server', source: other };
    (await gate.connectTcp(target, otherPurpose)).destroy();
    const rows = gate.ledger();
    expect(rows.find((row) => row.source.kind === 'server')).toMatchObject({ allowed: true, count: 1 });
  });

  it('revokes one rule through allow()’s handle', async () => {
    const { gate } = newGate();
    const handle = gate.allow({ host: 'db.example.com', port: 5432, protocol: 'tcp', purpose });
    handle.revoke();
    await denial(gate.connectTcp(target, purpose));
  });

  it('refuses once a rule’s expiresAt has passed', async () => {
    const { gate } = newGate();
    gate.allow({
      host: 'db.example.com',
      port: 5432,
      protocol: 'tcp',
      purpose,
      expiresAt: '2026-10-14T12:05:00.000Z',
    });
    (await gate.connectTcp(target, purpose)).destroy();
    clock = new Date('2026-10-14T12:05:00.000Z');
    await denial(gate.connectTcp(target, purpose));
  });
});

describe('checkOwn', () => {
  const window: EgressSource = { kind: 'reviewWindow', id: 'b1' };
  const browse: EgressPurpose = { applet: 'review', reason: 'browse', source: window };
  const page = { host: 'api.github.com', port: 443, protocol: 'https' as const };

  it('passes only by the asking owner’s own rules, and records a refusal like check()', () => {
    const { gate, sink, onDenied } = newGate();
    gate.allowFor({ kind: 'account', id: 'a1' }, [{ host: 'api.github.com', protocol: 'https' }], {
      applet: 'review',
      reason: 'codeHost',
    });
    expect(() => gate.check(page, browse)).not.toThrow();
    expect(() => gate.checkOwn(page, browse)).toThrow(expect.objectContaining({ code: 'EGRESS_DENIED' }));
    expect(onDenied).toHaveBeenCalledWith(expect.objectContaining({ host: 'api.github.com', port: 443 }));
    expect(sink.rows()).toContainEqual(
      expect.objectContaining({ host: 'api.github.com', blocked: 1, source: window }),
    );
    gate.allowFor(window, [{ host: 'api.github.com', port: 443, protocol: 'https' }], browse);
    expect(() => gate.checkOwn(page, browse)).not.toThrow();
  });

  it('doesn’t exempt loopback', () => {
    const { gate } = newGate();
    expect(() => gate.checkOwn({ host: '127.0.0.1', port: 3306, protocol: 'https' }, browse)).toThrow(
      expect.objectContaining({ code: 'EGRESS_DENIED' }),
    );
  });
});

describe('loopback', () => {
  const echo = async () => listenLoopback((socket) => socket.end());

  it('is allowed without a rule and not listed', async () => {
    const { gate } = newGate();
    const listener = await echo();
    try {
      (await gate.connectTcp({ host: '127.0.0.1', port: listener.port }, purpose)).destroy();
      gate.noteUse({ host: 'localhost', port: 5432, protocol: 'tcp' }, purpose);
      expect(gate.isAllowed({ host: '::1', port: 1, protocol: 'tcp' })).toBe(true);
      expect(gate.ledger()).toEqual([]);
    } finally {
      await listener.close();
    }
  });

  it('is allowed and listed in listed mode', async () => {
    const { gate } = newGate({ loopback: 'listed' });
    const listener = await echo();
    try {
      (await gate.connectTcp({ host: '127.0.0.1', port: listener.port }, purpose)).destroy();
      expect(gate.ledger()).toEqual([
        expect.objectContaining({ host: '127.0.0.1', port: listener.port, count: 1, allowed: true }),
      ]);
    } finally {
      await listener.close();
    }
  });
});

describe('ledger rows', () => {
  it('hold host, port, protocol, applet, reason and source only', async () => {
    const { gate } = newGate();
    gate.allow({ host: 'db.example.com', port: 5432, protocol: 'tcp', purpose });
    (await gate.connectTcp(target, purpose)).destroy();
    expect(Object.keys(gate.ledger()[0] ?? {}).sort()).toEqual(
      [
        'allowed',
        'applet',
        'blocked',
        'count',
        'firstSeen',
        'host',
        'lastUsed',
        'port',
        'protocol',
        'reason',
        'source',
        'sourceName',
      ].sort(),
    );
  });

  it('keep a row per owner for the same host', async () => {
    const { gate } = newGate();
    const second: EgressPurpose = { ...purpose, source: { kind: 'connection', id: 'c2' } };
    gate.allow({ host: 'db.example.com', port: 5432, protocol: 'tcp', purpose });
    gate.allow({ host: 'db.example.com', port: 5432, protocol: 'tcp', purpose: second });
    (await gate.connectTcp(target, purpose)).destroy();
    (await gate.connectTcp(target, second)).destroy();
    expect(gate.ledger()).toHaveLength(2);
  });
});
