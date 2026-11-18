import { MAX_MESSAGE_BYTES } from '@suite/driver-api/protocol';
import { describe, expect, it, vi } from 'vitest';

import { LATE_CALLS_MAX } from '#core/external-drivers/limits';

import { SCRIPTED_MANIFEST, scriptedDriver } from './scripted';

// The protocol client (WP 5.1 PR 2, plan §3.3.4, review focus 1): every message from the driver is untrusted. Each
// violation rejects every pending call with CONNECTION_LOST (`reason: 'protocol'`) and is reported once; nothing
// unparsed reaches the rest of the core. The handshake takes only a version at or below the host's (approval change
// 7), and after it only that version's messages are sent or accepted.

const lostProtocol = { code: 'CONNECTION_LOST', data: { reason: 'protocol' } };

/** A driver past its handshake, with a call to the database list hanging. */
async function hanging(bytes = false) {
  const driver = scriptedDriver({ bytes });
  driver.on('introspect.databases', () => undefined);
  const client = await driver.host.client();
  const pending = [
    client.request('introspect.databases', { sessionId: 's1' }),
    client.request('session.currentDatabase', { sessionId: 's1' }),
  ];
  for (const call of pending) call.catch(() => undefined);
  await new Promise((resolve) => setTimeout(resolve, 10));
  return { driver, client, pending };
}

async function expectViolation(run: Awaited<ReturnType<typeof hanging>>, reason: RegExp): Promise<void> {
  for (const call of run.pending) await expect(call).rejects.toMatchObject(lostProtocol);
  expect(run.driver.host.violations).toHaveLength(1);
  expect(run.driver.host.violations[0]).toMatch(reason);
  expect(run.client.closed).toBe(true);
}

describe('violations', () => {
  it('garbage on stdout', async () => {
    const run = await hanging(true);
    run.driver.write('this is not json\n');
    await expectViolation(run, /not JSON/);
  });

  // The host's flaky test (dev run 2026-11-14): the handshake's answer and a bad line in one chunk close the client
  // before the host sends its next call, which then must fail with the violation, not as a driver that stopped.
  it('a call after a violation fails with it, the handshake’s answer and the bad line arriving together', async () => {
    const driver = scriptedDriver({ bytes: true });
    driver.on('initialize', (_params, id) => {
      const result = {
        protocol: '1.0',
        driver: { name: 'Scripted', version: '1.0.0' },
        engines: [] as unknown[],
      };
      result.engines = SCRIPTED_MANIFEST.engines.map((e) => ({ id: e.info.engine, bulkTables: true }));
      driver.write(`${JSON.stringify({ jsonrpc: '2.0', id, result })}\nthis is not json\n`);
      return undefined;
    });
    const client = await driver.host.client();
    expect(client.closed).toBe(true);
    await expect(client.request('session.currentDatabase', { sessionId: 's1' })).rejects.toMatchObject(
      lostProtocol,
    );
    expect(driver.host.violations).toHaveLength(1);
  });

  it('invalid UTF-8', async () => {
    const run = await hanging(true);
    run.driver.write(new Uint8Array([0x7b, 0xff, 0xfe, 0x7d, 0x0a]));
    await expectViolation(run, /UTF-8/);
  });

  it('a line of 16 MiB + 1, before its newline arrives', async () => {
    const run = await hanging(true);
    run.driver.write(`"${'x'.repeat(MAX_MESSAGE_BYTES)}`);
    await expectViolation(run, /over 16777216 bytes/);
  });

  it('a response to an id never sent', async () => {
    const run = await hanging();
    run.driver.send({ jsonrpc: '2.0', id: 999, result: [] });
    await expectViolation(run, /id never sent/);
  });

  it('a request from the driver', async () => {
    const run = await hanging();
    run.driver.send({ jsonrpc: '2.0', id: 1, method: 'host.readFile', params: { path: '/etc/passwd' } });
    await expectViolation(run, /request from the driver/);
  });

  it('a result that fails its schema', async () => {
    const run = await hanging();
    const id = run.driver.received.find((m) => m.method === 'introspect.databases')!.id;
    run.driver.send({ jsonrpc: '2.0', id, result: [42] });
    await expectViolation(run, /introspect\.databases doesn't match its schema/);
  });

  it('an unknown notification, and one with bad params', async () => {
    const run = await hanging();
    run.driver.notify('host.pwn', {});
    await expectViolation(run, /doesn't have: host\.pwn/);
    const again = await hanging();
    again.driver.notify('session.lost', { sessionId: 'not valid!' });
    await expectViolation(again, /session\.lost don't match/);
  });

  it('a __proto__ key anywhere leaves Object.prototype untouched', async () => {
    const run = await hanging(true);
    const id = run.driver.received.find((m) => m.method === 'introspect.databases')!.id;
    run.driver.write(`{"jsonrpc":"2.0","id":${id},"result":["a"],"__proto__":{"polluted":1}}\n`);
    await expect(run.pending[0]).resolves.toEqual(['a']);
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
  });
});

// Review of #480, item 6.
describe('calls that gave up', () => {
  it('are kept for a late answer only up to a bound: an answer to one evicted is a violation', async () => {
    const driver = scriptedDriver();
    driver.on('introspect.databases', () => undefined);
    const client = await driver.host.client();
    const calls = Array.from({ length: LATE_CALLS_MAX + 1 }, () => {
      const controller = new AbortController();
      const call = client.request('introspect.databases', { sessionId: 's1' }, { signal: controller.signal });
      call.catch(() => undefined);
      controller.abort();
      return call;
    });
    for (const call of calls) await expect(call).rejects.toMatchObject({ code: 'CANCELLED' });
    const ids = driver.received.filter((m) => m.method === 'introspect.databases').map((m) => m.id!);
    // The newest is still known: its late answer is dropped quietly.
    driver.send({ jsonrpc: '2.0', id: ids.at(-1), result: ['late'] });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(driver.host.violations).toEqual([]);
    // The oldest was let go: an answer to it is to an id the client no longer knows.
    driver.send({ jsonrpc: '2.0', id: ids[0], result: ['late'] });
    await vi.waitFor(() => expect(driver.host.violations[0]).toMatch(/id never sent/));
  });
});

describe('the handshake', () => {
  it('takes the host’s version or an older minor, and then sends initialized', async () => {
    const driver = scriptedDriver();
    const client = await driver.host.client();
    expect(client.closed).toBe(false);
    expect(driver.received.map((m) => m.method)).toEqual(['initialize', 'initialized']);
    expect(driver.received[0]!.params).toMatchObject({ protocol: '1.0', maxMessageBytes: MAX_MESSAGE_BYTES });
  });

  it.each(['1.1', '2.0'])(
    'an answer of %s fails it with UNSUPPORTED protocol, and nothing more is sent',
    async (protocol) => {
      const driver = scriptedDriver();
      driver.on('initialize', () => ({
        protocol,
        driver: { name: 'Newer', version: '9' },
        engines: [{ id: 'scripted', bulkTables: false }],
      }));
      await expect(driver.host.client()).rejects.toMatchObject({
        code: 'UNSUPPORTED',
        data: { reason: 'protocol' },
      });
      expect(driver.received.map((m) => m.method)).toEqual(['initialize']);
    },
  );

  it('other engines than the manifest’s fail it with UNSUPPORTED handshake', async () => {
    const driver = scriptedDriver();
    driver.on('initialize', () => ({
      protocol: '1.0',
      driver: { name: 'Other', version: '1' },
      engines: [{ id: 'postgres-ish', bulkTables: false }],
    }));
    await expect(driver.host.client()).rejects.toMatchObject({
      code: 'UNSUPPORTED',
      data: { reason: 'handshake' },
    });
  });

  it('before the handshake, a notification is a violation and a request is refused locally', async () => {
    const driver = scriptedDriver();
    driver.on('initialize', () => undefined);
    const ready = driver.host.client();
    ready.catch(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, 10));
    const client = driver.host.current!;
    await expect(client.request('introspect.databases', { sessionId: 's1' })).rejects.toMatchObject({
      code: 'UNSUPPORTED',
    });
    driver.notify('session.lost', { sessionId: 's1' });
    await expect(ready).rejects.toMatchObject(lostProtocol);
    expect(driver.host.violations[0]).toMatch(/negotiated protocol/);
  });

  it('redacts and cuts the driver’s name and version', async () => {
    const driver = scriptedDriver();
    driver.host.secrets.add(['hunter2-canary-password']);
    driver.on('initialize', () => ({
      protocol: '1.0',
      driver: {
        name: `Driver hunter2-canary-password ${'n'.repeat(200)}`,
        version: 'v hunter2-canary-password',
      },
      engines: [{ id: 'scripted', bulkTables: false }],
    }));
    await driver.host.client();
    expect(driver.host.driver!.name).toMatch(/^Driver \[redacted\] n+$/);
    expect(driver.host.driver!.name).toHaveLength(64);
    expect(driver.host.driver!.version).toBe('v [redacted]');
  });
});
