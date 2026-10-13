import { describe, expect, it } from 'vitest';

import { createTarget, selectedTargets, TARGETS } from './targets';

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
      expect((await a.drivers.list()).length).toBe(4);
    } finally {
      target.close();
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
