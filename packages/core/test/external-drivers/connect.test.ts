import { suiteError } from '@suite/contracts';
import { FAKE_DIALECT_PROFILE } from '@suite/driver-api';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { RelayHandle } from '#core/external-drivers/adapter/descriptor';
import { CANCEL_TIMEOUT_MS, OPEN_GRACE_MS } from '#core/external-drivers/limits';
import { manifestFor } from './memory-host';
import { params, SCRIPTED_CAPABILITIES, scriptedDriver } from './scripted';

// Connecting through the adapter (WP 5.1 PR 2, plan §3.4.1, approval changes 8 and 9, review focus 5): a remote host
// must be reached through the relay before session.open resolves; a session claims no feature its manifest doesn't
// and keeps its manifest's lexer; session.open waits connectTimeoutMs + 5 s, and a late session is closed.

afterEach(() => {
  vi.useRealTimers();
});

function fakeRelay(accepted: number, lastError: ReturnType<typeof suiteError> | null = null) {
  const relay: RelayHandle & { closed: boolean; opened: unknown[] } = {
    host: '127.0.0.1',
    port: 40123,
    accepted: () => accepted,
    lastError: () => lastError,
    closed: false,
    opened: [],
    close: () => {
      relay.closed = true;
      return Promise.resolve();
    },
  };
  return relay;
}

const remote = () => params({ host: 'db.example.com', port: 5432 });

describe('connect', () => {
  it('sends the relay’s address with the real host as upstream, and connects once the relay accepted a socket', async () => {
    const driver = scriptedDriver();
    const relay = fakeRelay(1);
    const session = await driver
      .descriptor(() => Promise.resolve(relay))
      .connect(remote(), new AbortController().signal);
    expect(session.isAlive()).toBe(true);
    const open = driver.received.find((m) => m.method === 'session.open')!;
    expect(open.params['params']).toMatchObject({
      host: '127.0.0.1',
      port: 40123,
      upstream: { host: 'db.example.com', port: 5432 },
      ssl: { servername: 'db.example.com' },
    });
    expect(open.params['params']).not.toHaveProperty('socketFactory');
    await session.close();
    expect(relay.closed).toBe(true);
  });

  it('a relay that accepted nothing: session.close, CONNECTION_REFUSED naming the network gate, the relay closed', async () => {
    const driver = scriptedDriver();
    const relay = fakeRelay(0);
    await expect(
      driver.descriptor(() => Promise.resolve(relay)).connect(remote(), new AbortController().signal),
    ).rejects.toThrow(/network gate/);
    await vi.waitFor(() => expect(driver.received.some((m) => m.method === 'session.close')).toBe(true));
    expect(relay.closed).toBe(true);
  });

  it('the relay’s EGRESS_DENIED takes precedence over the driver’s own connect error', async () => {
    const driver = scriptedDriver();
    driver.on('session.open', () => {
      throw suiteError('CONNECTION_REFUSED', 'connection refused');
    });
    const denied = suiteError('EGRESS_DENIED', 'db.example.com isn’t allowed');
    await expect(
      driver
        .descriptor(() => Promise.resolve(fakeRelay(0, denied)))
        .connect(remote(), new AbortController().signal),
    ).rejects.toMatchObject({ code: 'EGRESS_DENIED' });
  });

  it('a loopback host (no relay) skips the check', async () => {
    const driver = scriptedDriver();
    const session = await driver.descriptor().connect(params(), new AbortController().signal);
    expect(session.isAlive()).toBe(true);
    expect(driver.received.find((m) => m.method === 'session.open')!.params['params']).toMatchObject({
      host: '127.0.0.1',
      upstream: null,
    });
  });

  it('a session that claims a feature its manifest doesn’t is a violation', async () => {
    const narrow = scriptedDriver({
      manifest: manifestFor({
        engine: 'scripted',
        displayName: 'Scripted',
        capabilities: { ...SCRIPTED_CAPABILITIES, features: ['explainPlan'] },
      }),
    });
    narrow.on('session.open', () => ({
      sessionId: 's1',
      server: { version: '1', versionNumber: 1, flavor: null },
      backendId: null,
      capabilities: { ...SCRIPTED_CAPABILITIES, features: ['explainPlan', 'locks'] },
    }));
    await expect(narrow.descriptor().connect(params(), new AbortController().signal)).rejects.toMatchObject({
      code: 'CONNECTION_LOST',
      data: { reason: 'protocol' },
    });
    expect(narrow.host.violations[0]).toMatch(/locks/);
  });

  it('a session profile with another lexer is a violation', async () => {
    const driver = scriptedDriver();
    driver.on('session.open', () => ({
      sessionId: 's1',
      server: { version: '1', versionNumber: 1, flavor: null },
      backendId: null,
      capabilities: SCRIPTED_CAPABILITIES,
      profile: { ...FAKE_DIALECT_PROFILE, sqlToolsDialect: 'generic' },
    }));
    await expect(driver.descriptor().connect(params(), new AbortController().signal)).rejects.toMatchObject({
      code: 'CONNECTION_LOST',
    });
    expect(driver.host.violations[0]).toMatch(/another lexer/);
  });

  it('session.open past connectTimeoutMs + 5 s rejects TIMEOUT, and a late session gets session.close', async () => {
    const driver = scriptedDriver();
    await driver.host.client();
    let answer: (value: unknown) => void = () => undefined;
    driver.on('session.open', () => new Promise((resolve) => (answer = resolve)));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const opened = driver
      .descriptor()
      .connect(params({ connectTimeoutMs: 1000 }), new AbortController().signal);
    opened.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(1000 + OPEN_GRACE_MS + 1);
    await expect(opened).rejects.toMatchObject({ code: 'TIMEOUT' });
    vi.useRealTimers();
    answer({
      sessionId: 'late1',
      server: { version: '1', versionNumber: 1, flavor: null },
      backendId: null,
      capabilities: SCRIPTED_CAPABILITIES,
    });
    await vi.waitFor(() =>
      expect(driver.received.find((m) => m.method === 'session.close')?.params).toEqual({
        sessionId: 'late1',
      }),
    );
    expect(driver.host.violations).toEqual([]);
  });

  it('an aborted connect rejects at once, and a late session gets session.close', async () => {
    const driver = scriptedDriver();
    let answer: (value: unknown) => void = () => undefined;
    driver.on('session.open', () => new Promise((resolve) => (answer = resolve)));
    const controller = new AbortController();
    const opened = driver.descriptor().connect(params(), controller.signal);
    await vi.waitFor(() => expect(driver.received.some((m) => m.method === 'session.open')).toBe(true));
    controller.abort();
    await expect(opened).rejects.toMatchObject({ code: 'CANCELLED' });
    answer({
      sessionId: 'late2',
      server: { version: '1', versionNumber: 1, flavor: null },
      backendId: null,
      capabilities: SCRIPTED_CAPABILITIES,
    });
    await vi.waitFor(() =>
      expect(driver.received.find((m) => m.method === 'session.close')?.params).toEqual({
        sessionId: 'late2',
      }),
    );
  });

  it('session.lost turns isAlive false', async () => {
    const driver = scriptedDriver();
    const session = await driver.descriptor().connect(params(), new AbortController().signal);
    driver.notify('session.lost', { sessionId: 's1', message: 'server closed the connection' });
    await vi.waitFor(() => expect(session.isAlive()).toBe(false));
    expect(driver.host.violations).toEqual([]);
  });

  // Review of #480, item 3.
  it('a session.lost for a session this driver closed is dropped quietly', async () => {
    const driver = scriptedDriver();
    const session = await driver.descriptor().connect(params(), new AbortController().signal);
    await session.close();
    driver.notify('session.lost', { sessionId: 's1' });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(driver.host.violations).toEqual([]);
    driver.notify('session.lost', { sessionId: 'never-opened' });
    await vi.waitFor(() => expect(driver.host.violations[0]).toMatch(/never opened/));
  });

  // Review of #480, item 5.
  it('cancel gives up after 5 s', async () => {
    const driver = scriptedDriver();
    const descriptor = driver.descriptor();
    const session = await descriptor.connect(params(), new AbortController().signal);
    driver.on('session.cancel', () => new Promise(() => undefined));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const cancelled = descriptor.cancel(session, () => Promise.reject(new Error('no aux sessions')));
    cancelled.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(CANCEL_TIMEOUT_MS + 1);
    await expect(cancelled).rejects.toMatchObject({ code: 'TIMEOUT' });
  });

  it('explainPlan on a closed session fails before anything is sent', async () => {
    const driver = scriptedDriver();
    const descriptor = driver.descriptor();
    const session = await descriptor.connect(params(), new AbortController().signal);
    await session.close();
    await expect(
      descriptor.explainPlan!(session, 'SELECT 1', { analyze: false, signal: new AbortController().signal }),
    ).rejects.toMatchObject({ code: 'CONNECTION_LOST' });
    expect(driver.received.some((m) => m.method === 'admin.explainPlan')).toBe(false);
  });

  it('lists with the manifest’s info, its source, and no process', () => {
    const driver = scriptedDriver();
    const descriptor = driver.descriptor();
    expect(descriptor.info).toMatchObject({
      engine: 'scripted',
      external: { driverId: 'scripted-driver', version: '0.1.0' },
    });
    expect(descriptor.info).not.toHaveProperty('unavailable');
    expect(descriptor.createDialect(null).quoteIdentifier('a"b')).toBe('"a""b"');
    expect(driver.received).toEqual([]);
  });
});
