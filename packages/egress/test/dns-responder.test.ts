import dgram from 'node:dgram';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { listenLoopbackDns, type DnsListener } from '../src';

// The `.test` DNS responder (sites design §7.3, Phase 3 plan §3.2.2): on 127.0.0.1 only, it answers `.test` names with
// loopback and nothing else. It never forwards or recurses: any other name is REFUSED, and a packet that isn't one
// plain question gets no answer at all. Every probe here waits at most 500 ms.

let responder: DnsListener;
beforeEach(async () => {
  responder = await listenLoopbackDns(0, { suffix: 'test' });
});
afterEach(async () => {
  await responder.close();
});

const A = 1;
const AAAA = 28;
const MX = 15;

/** A standard query: one question, recursion desired, optionally with extra bytes or a different header. */
function query(
  name: string,
  type: number,
  patch: { id?: number; qdcount?: number; flags?: number } = {},
): Buffer {
  const header = Buffer.alloc(12);
  header.writeUInt16BE(patch.id ?? 0x1234, 0);
  header.writeUInt16BE(patch.flags ?? 0x0100, 2);
  header.writeUInt16BE(patch.qdcount ?? 1, 4);
  const labels = name
    .split('.')
    .map((label) => Buffer.concat([Buffer.from([label.length]), Buffer.from(label)]));
  const tail = Buffer.alloc(4);
  tail.writeUInt16BE(type, 0);
  tail.writeUInt16BE(1, 2);
  return Buffer.concat([header, ...labels, Buffer.from([0]), tail]);
}

/** Sends `packet` to the responder; the reply, or null when none came within 500 ms. */
function send(packet: Buffer): Promise<Buffer | null> {
  return new Promise((resolve) => {
    const socket = dgram.createSocket('udp4');
    const timer = setTimeout(() => {
      socket.close();
      resolve(null);
    }, 500);
    socket.once('message', (reply) => {
      clearTimeout(timer);
      socket.close();
      resolve(reply);
    });
    socket.send(packet, responder.port, '127.0.0.1');
  });
}

const rcode = (reply: Buffer) => (reply.readUInt8(3) ?? 0) & 0x0f;
const answers = (reply: Buffer) => reply.readUInt16BE(6);

describe('the .test responder', () => {
  it('listens on 127.0.0.1 only', () => {
    expect(responder.address()).toEqual({ address: '127.0.0.1', port: responder.port });
  });

  it('answers A for a .test name with 127.0.0.1, echoing the question as asked', async () => {
    const asked = query('Shop.TEST', A, { id: 0xbeef });
    const reply = await send(asked);
    expect(reply).not.toBeNull();
    if (!reply) return;
    expect(reply.readUInt16BE(0)).toBe(0xbeef);
    expect(reply.readUInt8(2) & 0x80).toBe(0x80); // a response
    expect(reply.readUInt8(3) & 0x80).toBe(0); // recursion not available
    expect(rcode(reply)).toBe(0);
    expect(answers(reply)).toBe(1);
    expect(reply.subarray(12, asked.length)).toEqual(asked.subarray(12));
    expect([...reply.subarray(reply.length - 4)]).toEqual([127, 0, 0, 1]);
    expect(reply.length).toBeLessThanOrEqual(512);
  });

  it('answers a branch name and the bare suffix too', async () => {
    for (const name of ['feature-x.shop.test', 'test']) {
      const reply = await send(query(name, A));
      expect(reply && answers(reply), name).toBe(1);
    }
  });

  it('answers AAAA and other types for .test with no records', async () => {
    for (const type of [AAAA, MX]) {
      const reply = await send(query('shop.test', type));
      expect(reply && rcode(reply)).toBe(0);
      expect(reply && answers(reply)).toBe(0);
    }
  });

  it('refuses every other name: it never forwards or recurses', async () => {
    for (const name of ['example.com', 'shop.test.example.com', 'attest', 'localhost']) {
      const reply = await send(query(name, A));
      expect(reply && rcode(reply), name).toBe(5);
      expect(reply && answers(reply), name).toBe(0);
    }
  });

  it('ignores a packet that isn’t one plain question', async () => {
    const twoQuestions = query('shop.test', A, { qdcount: 2 });
    const aResponse = query('shop.test', A, { flags: 0x8100 });
    const notAQuery = query('shop.test', A, { flags: 0x2900 }); // opcode 5 (UPDATE)
    const compressed = Buffer.concat([
      query('shop.test', A).subarray(0, 12),
      Buffer.from([0xc0, 0x0c, 0, 1, 0, 1]),
    ]);
    const longLabel = query(`${'a'.repeat(64)}.test`, A);
    const chaos = query('shop.test', A);
    chaos.writeUInt16BE(3, chaos.length - 2); // class CH
    for (const packet of [
      twoQuestions,
      aResponse,
      notAQuery,
      compressed,
      longLabel,
      chaos,
      Buffer.from([1, 2, 3]),
    ])
      expect(await send(packet)).toBeNull();
  });

  it('keeps answering after a bad packet', async () => {
    await send(Buffer.from([0xff]));
    expect(await send(query('shop.test', A))).not.toBeNull();
  });
});
