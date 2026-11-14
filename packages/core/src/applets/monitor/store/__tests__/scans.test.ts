import { existsSync, statSync } from 'node:fs';
import path from 'node:path';

import { MONITOR_SCANS_KEPT, type MonitorScan } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { monitorScanId, openProjectScans, parseMonitorScanId, type NewInventoryItem } from '../index';
import { SERVER_ID, useMonitorStore } from './fixture';

// Monitor applet design §4.6, §4.12 and MON-23 (WP 16.10): a target's last 30 scans and the inventory the last one
// found, paged in the order it listed them, filtered by scope, name and check; a Project's in a private file of its own.

const T0 = Date.UTC(2026, 10, 14, 10, 0, 0);
const UUID = '0192f3a4-7b2c-7d4e-8f90-000000000000';

const scan = (n: number): MonitorScan => ({
  scanId: monitorScanId({ serverId: SERVER_ID }, UUID.replace(/0{4}$/, String(n).padStart(4, '0'))),
  target: { serverId: SERVER_ID },
  trigger: 'daily',
  state: 'done',
  step: null,
  startedAt: new Date(T0 + n * 60_000).toISOString(),
  finishedAt: null,
  files: [],
  packages: 0,
  private: 0,
  counts: { critical: 0, high: 0, medium: 0, low: 0, unknown: 0 },
  newFindings: 0,
  fixedFindings: 0,
  error: null,
});

const item = (name: string, extra: Partial<NewInventoryItem> = {}): NewInventoryItem => ({
  ecosystem: 'npm',
  name,
  version: '1.0.0',
  scope: 'frontend',
  location: { kind: 'release', app: 'shop', file: 'package-lock.json', dev: false },
  private: false,
  ...extra,
});

describe('monitor scans', () => {
  const f = useMonitorStore();

  it('keeps the newest 30 scans, newest first, and finds one by id', () => {
    for (let n = 1; n <= MONITOR_SCANS_KEPT + 2; n++) f.store.putScan(scan(n));
    const scans = f.store.scans();
    expect(scans).toHaveLength(MONITOR_SCANS_KEPT);
    expect(scans[0]?.scanId).toBe(scan(MONITOR_SCANS_KEPT + 2).scanId);
    expect(f.store.scan(scan(1).scanId)).toBeNull();
    const last = scan(MONITOR_SCANS_KEPT + 2);
    f.store.putScan({ ...last, state: 'failed', error: 'TOOL_FAILED' });
    expect(f.store.scan(last.scanId)).toMatchObject({ state: 'failed', error: 'TOOL_FAILED' });
  });

  it('pages the inventory in its order, filtered by scope, part of a name and check', () => {
    f.store.replaceInventory([
      item('openssl', { ecosystem: 'Ubuntu:24.04:LTS', scope: 'os', location: { kind: 'os' } }),
      item('axios'),
      item('@acme/ui', { private: true }),
      item('100%_real'),
    ]);
    const first = f.store.inventory({ limit: 2 });
    expect(first.items.map((i) => i.package.name)).toEqual(['openssl', 'axios']);
    expect(first.after).not.toBeNull();
    const next = f.store.inventory({ limit: 2, after: first.after ?? undefined });
    expect(next.items.map((i) => i.package.name)).toEqual(['@acme/ui', '100%_real']);
    expect(next.after).toBeNull();
    expect(f.store.inventory({ limit: 10, scope: 'os' }).items).toEqual([
      expect.objectContaining({
        package: { ecosystem: 'Ubuntu:24.04:LTS', name: 'openssl', version: '1.0.0' },
        location: { kind: 'os' },
        check: 'unchecked',
        findings: 0,
        checkedAt: null,
      }),
    ]);
    expect(f.store.inventory({ limit: 10, check: 'private' }).items.map((i) => i.package.name)).toEqual([
      '@acme/ui',
    ]);
    expect(f.store.inventory({ limit: 10, query: 'ACME' }).items.map((i) => i.package.name)).toEqual([
      '@acme/ui',
    ]);
    // `%` and `_` are themselves, not LIKE's wildcards.
    expect(f.store.inventory({ limit: 10, query: '0%_' }).items.map((i) => i.package.name)).toEqual([
      '100%_real',
    ]);
    expect(f.store.inventory({ limit: 10, query: '_' }).items.map((i) => i.package.name)).toEqual([
      '100%_real',
    ]);
    f.store.replaceInventory([item('vue')]);
    expect(f.store.inventory({ limit: 10 }).items.map((i) => i.package.name)).toEqual(['vue']);
  });

  it('keeps a Project’s scans in a private file of its own, opened only when asked to create it', () => {
    const projectId = '0192f3a4-7b2c-7d4e-8f90-aaaaaaaaaaaa';
    expect(openProjectScans(f.dataDir, projectId, false)).toBeNull();
    const scans = openProjectScans(f.dataDir, projectId, true);
    const file = path.join(f.dataDir, 'monitor-projects', projectId, 'scans.db');
    expect(existsSync(file)).toBe(true);
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600);
    scans?.putScan({ ...scan(1), target: { projectId } });
    scans?.close();
    expect(openProjectScans(f.dataDir, projectId, false)?.scans()).toHaveLength(1);
    expect(() => openProjectScans(f.dataDir, '../x', true)).toThrow();
  });

  it('names a scan’s target in its id', () => {
    expect(parseMonitorScanId(monitorScanId({ projectId: 'p1' }, UUID))).toEqual({ projectId: 'p1' });
    expect(parseMonitorScanId(scan(1).scanId)).toEqual({ serverId: SERVER_ID });
    expect(parseMonitorScanId('scan_0')).toBeNull();
  });
});
