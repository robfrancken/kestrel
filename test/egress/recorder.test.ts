import dns from 'node:dns';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import tls from 'node:tls';

import { createEgressGate, listenLoopback, memoryLedgerSink } from '@suite/egress';
import { installRecorder, missingFromLedger, recordedLedger } from '@suite/egress/testing';
import type { EgressPurpose } from '@suite/contracts';
import { afterEach, describe, expect, it } from 'vitest';

// The network recorder (suite principles §3.3): every TCP destination this process reaches, against every row any
// gate in it recorded. 192.0.2.1 is TEST-NET-1 (RFC 5737): nothing answers there, and each socket is destroyed at once.

const UNROUTABLE = '192.0.2.1';
const purpose: EgressPurpose = { applet: 'core', reason: 'test', source: { kind: 'connection', id: 'c1' } };

let recorder: ReturnType<typeof installRecorder> | null = null;
afterEach(() => {
  recorder?.uninstall();
  recorder = null;
});

const rawConnect = (host: string, port: number) =>
  net
    .connect({ host, port })
    .on('error', () => undefined)
    .destroy();

describe('installRecorder', () => {
  it('records a raw connect the ledger lacks, and the comparison reports it', () => {
    recorder = installRecorder();
    rawConnect(UNROUTABLE, 9);
    expect(recorder.destinations()).toEqual([{ host: UNROUTABLE, port: 9 }]);
    expect(missingFromLedger(recorder.destinations(), recordedLedger())).toEqual([
      { host: UNROUTABLE, port: 9 },
    ]);
  });

  it('finds a connect the gate made under a rule in the ledger', async () => {
    recorder = installRecorder();
    const gate = createEgressGate({ sink: memoryLedgerSink() });
    gate.allow({ host: UNROUTABLE, port: 9, protocol: 'tcp', purpose });
    const controller = new AbortController();
    const pending = gate.connectTcp({ host: UNROUTABLE, port: 9 }, purpose, controller.signal);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ code: 'CANCELLED' });
    expect(recorder.destinations()).toEqual([{ host: UNROUTABLE, port: 9 }]);
    expect(recordedLedger()).toContainEqual({ host: UNROUTABLE, port: 9 });
    expect(missingFromLedger(recorder.destinations(), recordedLedger())).toEqual([]);
  });

  it('records tls.connect and dns.lookup, a lookup without a port', async () => {
    recorder = installRecorder();
    tls
      .connect({ host: UNROUTABLE, port: 443 })
      .on('error', () => undefined)
      .destroy();
    await new Promise<void>((resolve) => dns.lookup('unlisted.invalid', () => resolve()));
    expect(recorder.destinations()).toEqual(
      expect.arrayContaining([
        { host: UNROUTABLE, port: 443 },
        { host: 'unlisted.invalid', port: null },
      ]),
    );
    // A lookup is covered by a row for that host on any port.
    expect(
      missingFromLedger([{ host: 'db.example.com', port: null }], [{ host: 'DB.example.com', port: 5432 }]),
    ).toEqual([]);
  });

  it('ignores a lookup of an IP address: it asks no DNS server', async () => {
    recorder = installRecorder({ loopback: true });
    await new Promise<void>((resolve) => dns.lookup('192.0.2.1', () => resolve()));
    await new Promise<void>((resolve) => dns.lookup('127.0.0.1', () => resolve()));
    await new Promise<void>((resolve) => dns.lookup('::1', () => resolve()));
    expect(recorder.destinations()).toEqual([]);
  });

  it('ignores loopback and Unix sockets, unless loopback is asked for', async () => {
    const listener = await listenLoopback((socket) => socket.destroy());
    const dir = mkdtempSync(path.join(tmpdir(), 'egress-recorder-'));
    try {
      recorder = installRecorder();
      net
        .connect({ host: '127.0.0.1', port: listener.port })
        .on('error', () => undefined)
        .destroy();
      net
        .connect({ path: path.join(dir, 'missing.sock') })
        .on('error', () => undefined)
        .destroy();
      expect(recorder.destinations()).toEqual([]);
      recorder.uninstall();
      recorder = installRecorder({ loopback: true });
      net
        .connect({ host: '127.0.0.1', port: listener.port })
        .on('error', () => undefined)
        .destroy();
      expect(recorder.destinations()).toEqual([{ host: '127.0.0.1', port: listener.port }]);
    } finally {
      await listener.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('appends each destination to a file as a JSON line', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'egress-recorder-'));
    const file = path.join(dir, 'destinations.jsonl');
    try {
      recorder = installRecorder({ file });
      rawConnect(UNROUTABLE, 9);
      rawConnect(UNROUTABLE, 9);
      rawConnect(UNROUTABLE, 10);
      const lines = readFileSync(file, 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as unknown);
      expect(lines).toEqual([
        { host: UNROUTABLE, port: 9 },
        { host: UNROUTABLE, port: 10 },
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('restores net, tls and dns when uninstalled', () => {
    const socketConnect = (): unknown =>
      Object.getOwnPropertyDescriptor(net.Socket.prototype, 'connect')?.value;
    const before = { socket: socketConnect(), tls: tls.connect, lookup: dns.lookup };
    installRecorder().uninstall();
    expect(socketConnect()).toBe(before.socket);
    expect(tls.connect).toBe(before.tls);
    expect(dns.lookup).toBe(before.lookup);
  });
});
