import { lstatSync, mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { MonitorService } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { monitorServerDir, openMonitorStore, removeMonitorServerDir } from '../index';
import { SERVER_ID, useMonitorStore } from './fixture';

// Monitor applet design §4.4 and §4.12: services and their state changes, pending updates with when each was first
// seen, facts, and the Server's private folder.

const T0 = Date.UTC(2026, 10, 14, 10, 0, 0);

const service = (id: string, state: MonitorService['state']): Omit<MonitorService, 'pinned'> => ({
  id,
  kind: 'systemd',
  name: id,
  state,
  since: null,
  restarts: 0,
  memoryBytes: null,
  lastResult: null,
  watched: true,
  logSourceIds: ['nginx-error'],
});

describe('monitor state', () => {
  const f = useMonitorStore();

  it('replaces the services, records each change of state and counts the checks one wasn’t running', () => {
    expect(f.store.writeServices([service('nginx.service', 'running')], T0)).toEqual([
      { id: 'nginx.service', from: null, to: 'running' },
    ]);
    expect(f.store.writeServices([service('nginx.service', 'failed')], T0 + 60_000)).toEqual([
      { id: 'nginx.service', from: 'running', to: 'failed' },
    ]);
    expect(f.store.writeServices([service('nginx.service', 'failed')], T0 + 120_000)).toEqual([]);
    expect(f.store.services()[0]).toMatchObject({
      state: 'failed',
      downChecks: 2,
      logSourceIds: ['nginx-error'],
    });
    // Unknown leaves the count; running clears it; a service gone from the list goes.
    f.store.writeServices([service('nginx.service', 'unknown')], T0 + 180_000);
    expect(f.store.services()[0]?.downChecks).toBe(2);
    f.store.writeServices(
      [service('nginx.service', 'running'), service('redis.service', 'running')],
      T0 + 240_000,
    );
    expect(f.store.services().map((s) => [s.id, s.downChecks])).toEqual([
      ['nginx.service', 0],
      ['redis.service', 0],
    ]);
    f.store.writeServices([service('redis.service', 'running')], T0 + 300_000);
    expect(f.store.services().map((s) => s.id)).toEqual(['redis.service']);
  });

  it('keeps when each pending update was first seen, across checks, security first', () => {
    const openssl = {
      name: 'openssl',
      from: '3.0.13-0ubuntu3.4',
      to: '3.0.13-0ubuntu3.5',
      security: true,
      origin: 'noble-security',
      phased: false,
    };
    const curl = { ...openssl, name: 'curl', security: false, origin: 'noble-updates' };
    f.store.writeUpdates([curl], T0);
    f.store.writeUpdates([curl, openssl], T0 + 60_000);
    const later = f.store.writeUpdates([curl, { ...openssl, to: '3.0.13-0ubuntu3.6' }], T0 + 120_000);
    expect(later.map((u) => [u.name, u.firstSeenAt])).toEqual([
      ['openssl', new Date(T0 + 60_000).toISOString()],
      ['curl', new Date(T0).toISOString()],
    ]);
    // Installed: gone, and seen again later it starts again.
    f.store.writeUpdates([curl], T0 + 180_000);
    expect(f.store.writeUpdates([curl, openssl], T0 + 240_000)[0]?.firstSeenAt).toBe(
      new Date(T0 + 240_000).toISOString(),
    );
    expect(f.store.pendingUpdates()).toHaveLength(2);
  });

  it('keeps the latest of each fact', () => {
    expect(f.store.fact('kernel')).toBeNull();
    f.store.setFact('kernel', { running: '6.8.0-48-generic' }, T0);
    f.store.setFact('kernel', { running: '6.8.0-49-generic' }, T0 + 1);
    expect(f.store.fact('kernel')).toEqual({ value: { running: '6.8.0-49-generic' }, at: T0 + 1 });
  });

  it('writes a cycle in one transaction: all of it or none', () => {
    expect(() =>
      f.store.transaction(() => {
        f.store.setFact('os', { id: 'ubuntu' }, T0);
        throw new Error('the cycle failed');
      }),
    ).toThrow('the cycle failed');
    expect(f.store.fact('os')).toBeNull();
  });

  it.skipIf(process.platform === 'win32')('keeps its folder and file private', () => {
    expect(statSync(monitorServerDir(f.dataDir, SERVER_ID)).mode & 0o777).toBe(0o700);
    expect(statSync(path.join(monitorServerDir(f.dataDir, SERVER_ID), 'monitor.db')).mode & 0o777).toBe(
      0o600,
    );
  });
});

describe('the monitor folder', () => {
  it.skipIf(process.platform === 'win32')(
    'refuses an id that isn’t one, and removes only a real folder',
    () => {
      const dataDir = mkdtempSync(path.join(tmpdir(), 'suite-monitor-dir-'));
      try {
        expect(() => monitorServerDir(dataDir, '../x')).toThrow(
          expect.objectContaining({ code: 'INVALID_INPUT' }),
        );
        const store = openMonitorStore(dataDir, SERVER_ID);
        store.close();
        removeMonitorServerDir(dataDir, SERVER_ID);
        expect(() => lstatSync(monitorServerDir(dataDir, SERVER_ID))).toThrow();
        removeMonitorServerDir(dataDir, SERVER_ID); // gone already: nothing to do

        // A symlink in the Server's place is left alone, and so is what it points to.
        const elsewhere = path.join(dataDir, 'elsewhere');
        mkdirSync(elsewhere);
        writeFileSync(path.join(elsewhere, 'keep.txt'), 'x');
        symlinkSync(elsewhere, monitorServerDir(dataDir, SERVER_ID));
        removeMonitorServerDir(dataDir, SERVER_ID);
        expect(statSync(path.join(elsewhere, 'keep.txt')).isFile()).toBe(true);
      } finally {
        rmSync(dataDir, { recursive: true, force: true });
      }
    },
  );
});
