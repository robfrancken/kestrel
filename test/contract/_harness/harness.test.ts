import { describe, expect, it } from 'vitest';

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
      expect(engines).toEqual(['duckdb', 'libsql', 'mariadb', 'mysql', 'postgres', 'sqlite']);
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
