import type { ConnectionConfig, ResolvedLink } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { chooseConnection, enginesForDriver } from '../explain/choose';

// Query-lens design §4.2 (C8b Task 2): the connection a captured query belongs to, for every row of the spec's tables.

const connection = (id: string, patch: Partial<ConnectionConfig> = {}): ConnectionConfig =>
  ({
    id,
    name: id,
    engine: 'mysql',
    environment: 'local',
    database: null,
    file: null,
    ...patch,
  }) as ConnectionConfig;

const link = (targetId: string): ResolvedLink => ({
  applet: 'database',
  kind: 'connection',
  targetId,
  name: targetId,
  environment: null,
});

const CONNECTIONS = [
  connection('my-shop', { engine: 'mysql', database: 'shop', environment: 'staging' }),
  connection('maria-blog', { engine: 'mariadb', database: 'blog', environment: 'local' }),
  connection('my-other', { engine: 'mysql', database: 'other', environment: 'local' }),
  connection('pg-shop', { engine: 'postgres', database: 'shop', environment: 'local' }),
  connection('lite', { engine: 'sqlite', file: '/data/shop.sqlite' }),
];

const choose = (patch: Partial<Parameters<typeof chooseConnection>[0]>) =>
  chooseConnection({
    driver: 'mysql',
    database: 'shop',
    links: [],
    connections: CONNECTIONS,
    environmentTag: 'local',
    ...patch,
  });

const ids = (choice: ReturnType<typeof chooseConnection>): string[] =>
  'options' in choice ? choice.options.map((o) => o.connectionId) : [];

describe('enginesForDriver', () => {
  it.each([
    ['mysql', ['mysql', 'mariadb']],
    ['mariadb', ['mysql', 'mariadb']],
    ['pgsql', ['postgres']],
    ['sqlite', ['sqlite']],
    ['sqlsrv', []],
    [undefined, []],
  ] as const)('%s → %j', (driver, engines) => {
    expect(enginesForDriver(driver)).toEqual(engines);
  });
});

describe('chooseConnection', () => {
  it('hides both actions for an unknown driver', () => {
    expect(choose({ driver: 'sqlsrv', links: [link('my-shop')] })).toEqual({ kind: 'hidden' });
    expect(choose({ driver: undefined })).toEqual({ kind: 'hidden' });
  });

  it('uses the one linked connection that fits', () => {
    expect(choose({ links: [link('my-shop'), link('pg-shop')] })).toEqual({
      kind: 'use',
      connectionId: 'my-shop',
    });
  });

  it('offers a menu of several fitting links, the matching database first', () => {
    const choice = choose({ links: [link('maria-blog'), link('my-other'), link('my-shop')] });
    expect(choice.kind).toBe('menu');
    expect(ids(choice)).toEqual(['my-shop', 'maria-blog', 'my-other']);
    expect(choice.kind === 'menu' && choice.options[0]).toMatchObject({ matchesDatabase: true });
  });

  it('explains an engine mismatch in the picker when only other engines are linked', () => {
    const choice = choose({ driver: 'pgsql', links: [link('my-shop'), link('lite')] });
    expect(choice).toMatchObject({ kind: 'picker', reason: 'engineMismatch', canLink: true });
    expect(ids(choice)).toEqual(['pg-shop']);
  });

  it('without links, lists saved connections that fit: same database, then the environment tag', () => {
    const choice = choose({ database: 'blog', environmentTag: 'staging' });
    expect(choice).toMatchObject({ kind: 'picker', reason: 'noLinks', canLink: true });
    // maria-blog has the database; my-shop has the tag; my-other has neither.
    expect(ids(choice)).toEqual(['maria-blog', 'my-shop', 'my-other']);
  });

  it('outside a Project, gives the picker without the link checkbox', () => {
    const choice = choose({ links: null, environmentTag: null });
    expect(choice).toMatchObject({ kind: 'picker', reason: 'noProject', canLink: false });
    expect(ids(choice)).toEqual(['my-shop', 'maria-blog', 'my-other']);
  });

  it('carries each connection’s environment tag, and still ranks by database first', () => {
    const choice = choose({ database: 'shop', environmentTag: 'local' });
    expect(choice.kind === 'picker' && choice.options.map((o) => [o.connectionId, o.environment])).toEqual([
      ['my-shop', 'staging'],
      ['maria-blog', 'local'],
      ['my-other', 'local'],
    ]);
  });

  it('gives an empty picker when nothing fits', () => {
    expect(choose({ driver: 'pgsql', connections: [CONNECTIONS[0]!] })).toEqual({
      kind: 'picker',
      reason: 'noLinks',
      options: [],
      canLink: true,
    });
  });

  it('shows a SQLite option with its file, and matches its file to the database', () => {
    const choice = choose({ driver: 'sqlite', database: '/data/shop.sqlite', links: [] });
    expect(choice.kind === 'picker' && choice.options).toEqual([
      {
        connectionId: 'lite',
        name: 'lite',
        engine: 'sqlite',
        database: null,
        environment: 'local',
        file: '/data/shop.sqlite',
        matchesDatabase: true,
      },
    ]);
  });

  it('ignores links to other applets and to connections that are gone', () => {
    const other: ResolvedLink = { ...link('my-shop'), applet: 'shared', kind: 'server' };
    expect(choose({ links: [other, link('deleted')] })).toMatchObject({ kind: 'picker', reason: 'noLinks' });
  });
});
