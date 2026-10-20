import net from 'node:net';

import { createEgressGate, listenLoopback, memoryLedgerSink } from '@suite/egress';
import { describe, expect, it } from 'vitest';

import { freePort, loopbackProbe, portCandidates, preferredPorts } from '#core/applets/sites/ports';

// Local sites design §5.1 and §5.5: preferred ports from sites.basePort, unique across sites; at start a busy port
// moves to the next free one, up to basePort + 799.

describe('preferredPorts', () => {
  it('hands out the lowest ports from basePort up that no site holds', () => {
    expect(preferredPorts(3, 8200, new Set([8200, 8202]))).toEqual([8201, 8203, 8204]);
    expect(preferredPorts(0, 8200, new Set())).toEqual([]);
  });
});

describe('portCandidates', () => {
  it('tries the preferred port, then up to basePort + 799, then wraps to basePort', () => {
    const ports = portCandidates(8998, 8200);
    expect(ports.slice(0, 3)).toEqual([8998, 8999, 8200]);
    expect(ports).toHaveLength(800);
    expect(ports.at(-1)).toBe(8997);
  });

  it('tries a preferred port outside the range first, then the whole range', () => {
    const ports = portCandidates(3000, 8200);
    expect(ports.slice(0, 2)).toEqual([3000, 8200]);
    expect(ports).toHaveLength(801);
  });
});

describe('freePort', () => {
  const freeExcept =
    (busy: number[]) =>
    (port: number): Promise<boolean> =>
      Promise.resolve(!busy.includes(port));

  it('keeps the preferred port when it is free', async () => {
    expect(await freePort(8200, 8200, new Set(), freeExcept([]))).toBe(8200);
  });

  it('moves past busy ports and ports this core already gave out', async () => {
    expect(await freePort(8200, 8200, new Set([8201]), freeExcept([8200, 8202]))).toBe(8203);
  });

  it('gives null when the whole range is busy', async () => {
    expect(await freePort(8200, 8200, new Set(), () => Promise.resolve(false))).toBeNull();
  });
});

describe('loopbackProbe', () => {
  const gate = createEgressGate({ sink: memoryLedgerSink() });
  const probe = loopbackProbe(gate, {
    applet: 'sites',
    reason: 'port',
    source: { kind: 'provider', id: 'sites' },
  });

  it('says busy while something listens on 127.0.0.1, and free once it stops', async () => {
    const listener = await listenLoopback((socket) => socket.destroy());
    expect(await probe(listener.port)).toBe(false);
    await listener.close();
    expect(await probe(listener.port)).toBe(true);
  });

  it('says busy when something listens on every address', async () => {
    const server = net.createServer((socket) => socket.destroy());
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const { port } = server.address() as net.AddressInfo;
    try {
      expect(await probe(port)).toBe(false);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
