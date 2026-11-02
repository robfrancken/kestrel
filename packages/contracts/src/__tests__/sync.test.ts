import { describe, expect, it } from 'vitest';

import {
  CORE_EVENTS,
  CORE_METHODS,
  EgressSourceSchema,
  NAMESPACE_OWNERS,
  NON_PORTABLE_SETTINGS,
  SECRET_NAME_PATTERN,
  SETTING_KEYS,
  STARTUP_SQL_MAX_LENGTH,
  SYNC_ID_PATTERN,
  SYNC_ITEMS_MAX,
  SYNC_PASSPHRASE_MAX,
  SYNC_PASSPHRASE_MIN,
  SYNC_SETTING_KEYS,
  SyncItemSchema,
  SyncStatusSchema,
  SyncTargetSchema,
  type SettingKey,
} from '../index';

// WP 5.20 (2.47.0, 02 §5.ax; plan `.superpowers/plans/2026-10-29-wp-5.20-sync.md` §5.1 and briefs/sync-plan.md):
// settings and connection sync through a folder or a git repository the user controls.

const params = (name: keyof typeof CORE_METHODS, value: unknown): boolean =>
  CORE_METHODS[name].params.safeParse(value).success;

describe('sync settings (an allowlist)', () => {
  it('every NON_PORTABLE_SETTINGS entry is a SETTING_KEYS key, and the five sites keys, protection.confirmTags and updates.channel are in it', () => {
    for (const key of NON_PORTABLE_SETTINGS) expect(SETTING_KEYS, key).toContain(key);
    for (const key of [
      'sites.basePort',
      'sites.routerPort',
      'sites.httpsPort',
      'sites.dnsPort',
      'sites.containerRuntime',
      'protection.confirmTags',
      'updates.channel',
      // WP 5.2 (2.48.0): where this computer fetches the driver registry from.
      'plugins.registryUrl',
    ] as const)
      expect(NON_PORTABLE_SETTINGS).toContain(key);
  });

  it('every SETTING_KEYS key is in exactly one of SYNC_SETTING_KEYS, NON_PORTABLE_SETTINGS and snippets.library', () => {
    const homes = (key: SettingKey): string[] => [
      ...(SYNC_SETTING_KEYS.includes(key) ? ['sync'] : []),
      ...(NON_PORTABLE_SETTINGS.includes(key) ? ['nonPortable'] : []),
      ...(key === 'snippets.library' ? ['snippets'] : []),
    ];
    const wrong = SETTING_KEYS.filter((key) => homes(key).length !== 1).map(
      (key) => `${key}: ${homes(key).join()}`,
    );
    expect(wrong).toEqual([]);
    for (const key of SYNC_SETTING_KEYS) expect(SETTING_KEYS, key).toContain(key);
  });

  it('snippets.library stays portable', () => {
    expect(NON_PORTABLE_SETTINGS).not.toContain('snippets.library');
    // It travels in the snippets scope, one file per snippet, not as a setting.
    expect(SYNC_SETTING_KEYS).not.toContain('snippets.library');
  });

  it('a limit whose rise sends or allows more syncs only where a hold guards it', () => {
    // Held when raised (plan §3.4): mcp.maxRows and mcp.timeoutSeconds. No rule guards these, so they stay here.
    expect(SYNC_SETTING_KEYS).toEqual(expect.arrayContaining(['mcp.maxRows', 'mcp.timeoutSeconds']));
    for (const key of ['mcp.writeRowsMax', 'ai.maxContextTokens', 'ai.maxOutputTokens'] as const)
      expect(NON_PORTABLE_SETTINGS).toContain(key);
  });
});

describe('sync ids', () => {
  it('SYNC_ID_PATTERN takes lower-case ids and refuses Windows device names, upper case and paths', () => {
    for (const id of [
      '0191f0a0-0000-7000-8000-000000000001',
      'a',
      'my_group',
      'com10',
      'console',
      'x'.repeat(64),
    ])
      expect(SYNC_ID_PATTERN.test(id), id).toBe(true);
    for (const id of [
      'con',
      'nul',
      'aux',
      'prn',
      'com1',
      'com9',
      'lpt1',
      'lpt9',
      'ABC',
      '',
      '../x',
      'a.json',
      'x'.repeat(65),
    ])
      expect(SYNC_ID_PATTERN.test(id), id).toBe(false);
  });
});

describe('sync.* (WP 5.20)', () => {
  it('is a shared namespace of 7 methods, with sync.changed, connections.changed and savedQueries.changed broadcast', () => {
    expect(NAMESPACE_OWNERS['sync']).toBe('shared');
    expect(
      Object.keys(CORE_METHODS)
        .filter((name) => name.startsWith('sync.'))
        .sort(),
    ).toEqual([
      'sync.configure',
      'sync.disable',
      'sync.items',
      'sync.now',
      'sync.resolve',
      'sync.setPassphrase',
      'sync.status',
    ]);
    for (const name of ['sync.changed', 'connections.changed', 'savedQueries.changed'] as const)
      expect(CORE_EVENTS[name].routing, name).toBe('broadcast');
  });

  it('SyncTarget refuses a relative path', () => {
    expect(SyncTargetSchema.safeParse({ kind: 'folder', path: '/Users/me/Dropbox/suite' }).success).toBe(
      true,
    );
    expect(SyncTargetSchema.safeParse({ kind: 'git', path: 'C:\\sync' }).success).toBe(true);
    for (const path of ['sync', './sync', '~/sync', '//server/share'])
      expect(SyncTargetSchema.safeParse({ kind: 'folder', path }).success, path).toBe(false);
    expect(SyncTargetSchema.safeParse({ kind: 'cloud', path: '/x' }).success).toBe(false);
  });

  it('configure takes at least one scope, no duplicate, and no unknown key', () => {
    const target = { kind: 'folder', path: '/sync' };
    expect(params('sync.configure', { target, scopes: ['connections'], secrets: 'exclude' })).toBe(true);
    expect(params('sync.configure', { target, scopes: [], secrets: 'exclude' })).toBe(false);
    expect(params('sync.configure', { target, scopes: ['settings', 'settings'], secrets: 'exclude' })).toBe(
      false,
    );
    expect(params('sync.configure', { target, scopes: ['history'], secrets: 'exclude' })).toBe(false);
    expect(params('sync.configure', { target, scopes: ['settings'], secrets: 'all' })).toBe(false);
    expect(
      params('sync.configure', { target, scopes: ['settings'], secrets: 'exclude', passphrase: 'x' }),
    ).toBe(false);
  });

  it('resolve refuses 0 and 201 ids', () => {
    const ids = (n: number) => Array.from({ length: n }, (_, i) => `item-${i}`);
    expect(params('sync.resolve', { itemIds: ids(1), keep: 'local' })).toBe(true);
    expect(params('sync.resolve', { itemIds: ids(SYNC_ITEMS_MAX), keep: 'remote' })).toBe(true);
    expect(params('sync.resolve', { itemIds: [], keep: 'local' })).toBe(false);
    expect(params('sync.resolve', { itemIds: ids(SYNC_ITEMS_MAX + 1), keep: 'local' })).toBe(false);
    expect(params('sync.resolve', { itemIds: ids(1), keep: 'both' })).toBe(false);
  });

  it('setPassphrase refuses 11 and 1,025 characters at the schema', () => {
    expect(SYNC_PASSPHRASE_MIN).toBe(12);
    expect(SYNC_PASSPHRASE_MAX).toBe(1024);
    expect(params('sync.setPassphrase', { passphrase: 'x'.repeat(12) })).toBe(true);
    expect(params('sync.setPassphrase', { passphrase: 'x'.repeat(1024), replace: true })).toBe(true);
    expect(params('sync.setPassphrase', { passphrase: null })).toBe(true);
    expect(params('sync.setPassphrase', { passphrase: 'x'.repeat(11) })).toBe(false);
    expect(params('sync.setPassphrase', { passphrase: 'x'.repeat(1025) })).toBe(false);
  });

  // Review of #492, item 1: a runsCode hold shows the startup SQL in full, so a folder can't hide code past a cut.
  it('an item change holds startup SQL at its full length, and no more', () => {
    const item = (remote: string) => ({
      id: 'i1',
      type: 'held',
      entity: { kind: 'connection', id: 'c1', name: 'prod' },
      reasons: ['runsCode'],
      local: null,
      remote: null,
      changes: [{ field: 'startupSql', local: null, remote }],
      at: '2026-11-02T10:00:00.000Z',
    });
    expect(SyncItemSchema.safeParse(item('x'.repeat(STARTUP_SQL_MAX_LENGTH))).success).toBe(true);
    expect(SyncItemSchema.safeParse(item('x'.repeat(STARTUP_SQL_MAX_LENGTH + 1))).success).toBe(false);
  });

  // Review of #492, item 2.
  it('items lists at most SYNC_ITEMS_MAX items', () => {
    const result = CORE_METHODS['sync.items'].result;
    const items = (n: number) => ({
      items: Array.from({ length: n }, (_, i) => ({
        id: `i${i}`,
        type: 'conflict',
        entity: { kind: 'setting', id: 'grid.fontSize', name: 'grid.fontSize' },
        reasons: [],
        local: null,
        remote: null,
        changes: [],
        at: '2026-11-02T10:00:00.000Z',
      })),
    });
    expect(result.safeParse(items(SYNC_ITEMS_MAX)).success).toBe(true);
    expect(result.safeParse(items(SYNC_ITEMS_MAX + 1)).success).toBe(false);
  });

  it('status carries hasPassphrase and never a passphrase, a key or a complete flag', () => {
    const status = {
      state: 'idle',
      target: { kind: 'folder', path: '/sync' },
      scopes: ['connections', 'settings'],
      secrets: 'encrypt',
      hasPassphrase: true,
      passphraseSaved: true,
      machine: { id: '0191f0a0-0000-7000-8000-00000000f001', label: 'Laptop' },
      lastSyncAt: '2026-11-02T10:00:00.000Z',
      error: null,
      skipped: 0,
      items: { conflicts: 0, held: 0 },
      git: null,
    };
    expect(SyncStatusSchema.safeParse(status).success).toBe(true);
    for (const extra of ['passphrase', 'key', 'complete'])
      expect(SyncStatusSchema.safeParse({ ...status, [extra]: 'x' }).success, extra).toBe(false);
  });

  it('the passphrase param is named so the core logger redacts it (SECRET_NAME_PATTERN)', () => {
    const shape = CORE_METHODS['sync.setPassphrase'].params as unknown as { shape: Record<string, unknown> };
    const secretNames = Object.keys(shape.shape).filter((name) => SECRET_NAME_PATTERN.test(name));
    expect(secretNames).toEqual(['passphrase']);
  });

  it("egress sources take sync's git remote", () => {
    expect(EgressSourceSchema.safeParse({ kind: 'sync', id: 'github.com' }).success).toBe(true);
  });
});
