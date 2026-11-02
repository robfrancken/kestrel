import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { binaryOnPath, caseTimeout } from './index';
import { createTarget, selectedTargets, TARGETS, testMainClient, type ConfirmCommandCall } from './targets';

describe('contract targets', () => {
  it('runs every target unless SUITE_CONTRACT_TARGETS picks some', () => {
    expect(selectedTargets({})).toEqual(['mock', 'core']);
    expect(selectedTargets({ SUITE_CONTRACT_TARGETS: ' mock ' })).toEqual(['mock']);
    expect(() => selectedTargets({ SUITE_CONTRACT_TARGETS: 'mock,postgres' })).toThrow(/postgres/);
  });

  it.each(TARGETS)('connects windows to %s with a completed handshake', async (name) => {
    const target = createTarget(name);
    try {
      const a = target.openWindow('a');
      const b = target.openWindow('b');
      await Promise.all([a.ready, b.ready]);
      // Every engine both targets serve, by name: a new driver (DuckDB, #262) shows here as itself, not as a count.
      const engines = (await a.drivers.list()).map((driver) => driver.engine).sort();
      expect(engines).toEqual([
        'clickhouse',
        'cockroachdb',
        'duckdb',
        'libsql',
        'mariadb',
        'mysql',
        'postgres',
        'redshift',
        'sqlite',
        'sqlserver',
      ]);
    } finally {
      target.close();
    }
  });

  it("approves every pre-connect command in the core's stand-in for main, and records each", async () => {
    const calls: ConfirmCommandCall[] = [];
    const main = testMainClient(calls);
    const params = {
      windowId: null,
      connectionName: 'shop-prod',
      destination: 'app@db.example.com:5432/shop',
      program: '/usr/bin/aws',
      args: ['rds', 'generate-db-auth-token'],
      env: { AWS_PROFILE: 'prod' },
      cwd: '/home/me',
    };
    expect(await main.main.confirmCommand(params)).toEqual({ confirmed: true });
    expect(calls).toEqual([params]);
    const mock = createTarget('mock');
    try {
      expect(mock.confirmCommandCalls).toEqual([]); // the mock never asks
    } finally {
      mock.close();
    }
  });

  it.each(TARGETS)('gives every %s instance its own state', async (name) => {
    if (name === 'core') return; // The core has no writable namespace until WP 1.7; the mock proves isolation.
    const first = createTarget(name);
    const second = createTarget(name);
    try {
      await first.openWindow().uiState.set({ key: 'k', value: 1 });
      expect(await second.openWindow().uiState.get({ key: 'k' })).toEqual({ value: null });
    } finally {
      first.close();
      second.close();
    }
  });
});

describe('case timeouts', () => {
  // A loaded dev run timed core cases out at Vitest's 5 s (query, diff, code, results, sites' tunnel tools).
  it('gives core cases 20 s and mock cases 5 s by default', () => {
    expect(caseTimeout('core')).toBe(20_000);
    expect(caseTimeout('mock')).toBe(5_000);
  });

  it("lets a case ask for longer, never for less than its target's default", () => {
    expect(caseTimeout('mock', 15_000)).toBe(15_000);
    expect(caseTimeout('core', 60_000)).toBe(60_000);
    expect(caseTimeout('core', 10_000)).toBe(20_000);
  });
});

describe.skipIf(process.platform === 'win32')('binaryOnPath', () => {
  it('passes over a script on PATH (a wrapper such as Lerd’s php) without running it, for the next program', () => {
    const base = mkdtempSync(join(tmpdir(), 'suite-harness-path-'));
    try {
      const shims = join(base, 'shims');
      const bins = join(base, 'bins');
      mkdirSync(shims);
      mkdirSync(bins);
      const ran = join(base, 'ran');
      writeFileSync(join(shims, 'php'), `#!/bin/sh\ntouch '${ran}'\nexec lerd php "$@"\n`);
      chmodSync(join(shims, 'php'), 0o755);
      copyFileSync('/bin/echo', join(bins, 'php'));
      chmodSync(join(bins, 'php'), 0o755);

      expect(binaryOnPath('php', [shims, bins].join(delimiter))).toBe(join(bins, 'php'));
      expect(binaryOnPath('php', shims)).toBeNull();
      expect(binaryOnPath('php', ['relative/dir', bins].join(delimiter))).toBe(join(bins, 'php'));
      expect(existsSync(ran)).toBe(false);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});
