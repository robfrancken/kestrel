import { describe, expect, it } from 'vitest';

import type { ConnectionConfig } from '@suite/contracts';

import type { CoreServices } from '#core/services';
import { dropOwnSql } from '#core/snapshots/engines';
import { isOwnSnapshotDatabase, shortId, snapshotDatabaseName } from '#core/snapshots/names';
import { targetOf } from '#core/snapshots/targets';
import type { SnapshotRow } from '#core/store/types';

// Capture and snapshot design §11–§12 and the #352 notes (WP 13.19a): {brand}'s own server names, the check before
// every DROP DATABASE, and a linked connection judged by its link's environment.

const ID = '0192f3a4-7b2c-4d4e-8f90-1a2b3c4d5e6f';

describe('snapshot database names', () => {
  it('are the database’s name and the id’s last 12 hex digits, cut to 63 bytes with a hash when long', () => {
    expect(shortId(ID)).toBe('1a2b3c4d5e6f');
    expect(snapshotDatabaseName('shop', ID)).toBe('shop__snap_1a2b3c4d5e6f');
    const long = snapshotDatabaseName('a'.repeat(80), ID);
    expect(Buffer.byteLength(long)).toBeLessThanOrEqual(63);
    expect(long).toMatch(/^a+_[0-9a-f]{6}__snap_1a2b3c4d5e6f$/);
    expect(snapshotDatabaseName('b'.repeat(80), ID)).not.toBe(long.replaceAll('a', 'b'));
  });

  it('are {brand}’s own only for the snapshot whose id they end in', () => {
    expect(isOwnSnapshotDatabase('shop__snap_1a2b3c4d5e6f', ID)).toBe(true);
    expect(isOwnSnapshotDatabase('shop__snap_ffffffffffff', ID)).toBe(false);
    expect(isOwnSnapshotDatabase('shop', ID)).toBe(false);
    expect(isOwnSnapshotDatabase('shop__snap_1a2b3c4d5e6f_x', ID)).toBe(false);
  });
});

/** Services with one connection, linked to the environments `links` names in a Project. */
function services(
  environment: ConnectionConfig['environment'],
  links: ('local' | 'staging')[] = [],
): CoreServices {
  const config = { id: 'c', name: 'shop', engine: 'postgres', environment } as ConnectionConfig;
  return {
    store: {
      connections: { get: (id: string) => (id === 'c' ? config : null) },
      projectLinks: {
        forTarget: () => links.map((_, n) => ({ projectId: 'p', environmentKey: `e${n}` })),
      },
      projects: {
        get: () => ({ data: { environments: links.map((tag, n) => ({ key: `e${n}`, tag })) } }),
      },
    },
    connections: { dialect: () => ({ quoteIdentifier: (name: string) => `"${name}"` }) },
  } as unknown as CoreServices;
}

const row = (patch: Partial<SnapshotRow>): SnapshotRow => ({
  id: ID,
  kind: 'restorable',
  engine: 'postgres',
  connectionId: 'c',
  database: 'shop',
  method: 'template',
  file: null,
  serverName: 'shop__snap_1a2b3c4d5e6f',
  label: null,
  origin: 'user',
  siteId: null,
  bytes: 1,
  createdAt: '2026-10-28T10:00:00.000Z',
  ...patch,
});

describe('the check before DROP DATABASE', () => {
  it('drops a snapshot’s own database on a local connection', () => {
    expect(dropOwnSql(services('local'), row({}))).toBe('DROP DATABASE IF EXISTS "shop__snap_1a2b3c4d5e6f"');
  });

  it('refuses any other name, and a connection that is no longer local, its own or its link’s', () => {
    expect(() => dropOwnSql(services('local'), row({ serverName: 'shop' }))).toThrow(
      /isn’t this snapshot’s own/,
    );
    expect(() => dropOwnSql(services('staging'), row({}))).toThrow(
      expect.objectContaining({ data: { reason: 'targetNotLocal' } }),
    );
    expect(() => dropOwnSql(services('local', ['staging']), row({}))).toThrow(
      expect.objectContaining({ data: { reason: 'targetNotLocal' } }),
    );
  });
});

describe('a connection’s environment', () => {
  it('is its link’s when it has one, and its own tag otherwise', () => {
    expect(targetOf(services('development'), 'c')).toMatchObject({ tag: 'development', local: true });
    expect(targetOf(services('development', ['local']), 'c')).toMatchObject({ tag: 'local', local: true });
    expect(targetOf(services('local', ['staging']), 'c')).toMatchObject({ tag: 'staging', local: false });
  });
});
