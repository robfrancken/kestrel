import {
  DEFAULT_SAFE_MODE_LEVELS,
  type ConnectionConfig,
  type ConnectionGroup,
  type EnvironmentTag,
} from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { effectiveSafety, engineBadge, environmentCounts } from '../composables/format';
import { layoutTree, matches, UNGROUPED, type TreeRow } from '../stores/tree';

// The start page's pure parts (start-page redesign): the grouped list with its environment filter, the group headers'
// counts and environments, "Not in a group", the effective safety level and the engine badges.

const GROUP_IDS = { shop: 'g-shop', local: 'g-local' };
const FIXTURE_GROUPS: ConnectionGroup[] = [
  { id: GROUP_IDS.shop, name: 'Shop', parentId: null, order: 0, collapsed: false },
  { id: GROUP_IDS.local, name: 'Local', parentId: null, order: 1, collapsed: false },
];

function connection(
  id: string,
  engine: string,
  environment: EnvironmentTag,
  groupId: string | null,
  order: number,
): ConnectionConfig {
  return {
    id,
    name: id,
    engine,
    groupId,
    order,
    environment,
    color: null,
    safeMode: 'default',
    host: engine === 'sqlite' ? null : `${id}.internal`,
    port: null,
    database: null,
    user: null,
    socketPath: null,
    file: engine === 'sqlite' ? `~/${id}.sqlite` : null,
    ssl: { mode: 'disable', caFile: null, certFile: null, keyFile: null },
    ssh: null,
    options: {},
    secretPolicy: {},
    storedSecrets: [],
    createdAt: '2026-09-01T09:00:00.000Z',
    updatedAt: '2026-09-01T09:00:00.000Z',
    lastUsedAt: null,
  };
}

const prodEu = 'prod-eu';
const stagingShop = 'staging-shop';
const devMaria = 'dev-maria';
const localSqlite = 'local-sqlite';
const FIXTURE_CONNECTIONS = [
  connection(prodEu, 'postgres', 'production', GROUP_IDS.shop, 0),
  connection(stagingShop, 'mysql', 'staging', GROUP_IDS.shop, 1),
  connection(devMaria, 'mariadb', 'development', GROUP_IDS.local, 0),
  connection(localSqlite, 'sqlite', 'local', GROUP_IDS.local, 1),
];
const scratch = connection('scratch', 'sqlite', 'local', null, 0);
const ALL = { query: '', environment: null };
const ids = (rows: TreeRow[]): string[] => rows.map((r) => r.id);

describe('matches', () => {
  it('filters by environment as well as by name, host, database or file', () => {
    const prod = connection(prodEu, 'postgres', 'production', null, 0);
    expect(matches(prod, { query: 'PROD-EU.int', environment: null })).toBe(true);
    expect(matches(prod, { query: '', environment: 'production' })).toBe(true);
    expect(matches(prod, { query: '', environment: 'staging' })).toBe(false);
    expect(matches(prod, { query: 'nothing', environment: 'production' })).toBe(false);
  });
});

describe('layoutTree', () => {
  it('gives each group the count and the environments of the connections inside it', () => {
    const rows = layoutTree(FIXTURE_CONNECTIONS, FIXTURE_GROUPS, new Set(), ALL);
    const shop = rows.find((r) => r.id === GROUP_IDS.shop);
    expect(shop).toMatchObject({ kind: 'group', count: 2, environments: ['production', 'staging'] });
    const local = rows.find((r) => r.id === GROUP_IDS.local);
    expect(local).toMatchObject({ count: 2, environments: ['development', 'local'] });
  });

  it('counts a collapsed group too', () => {
    const rows = layoutTree(FIXTURE_CONNECTIONS, FIXTURE_GROUPS, new Set([GROUP_IDS.shop]), ALL);
    expect(ids(rows)).toEqual([GROUP_IDS.shop, GROUP_IDS.local, devMaria, localSqlite]);
    expect(rows[0]).toMatchObject({ expanded: false, count: 2 });
  });

  it('shows only one environment, with every group open, while filtering by it', () => {
    const rows = layoutTree(FIXTURE_CONNECTIONS, FIXTURE_GROUPS, new Set([GROUP_IDS.shop]), {
      query: '',
      environment: 'staging',
    });
    expect(ids(rows)).toEqual([GROUP_IDS.shop, stagingShop]);
    expect(rows[0]).toMatchObject({ expanded: true, count: 1, environments: ['staging'] });
  });

  it('puts connections outside any group under "Not in a group" when there are groups', () => {
    const rows = layoutTree([...FIXTURE_CONNECTIONS, scratch], FIXTURE_GROUPS, new Set(), ALL);
    expect(ids(rows)).toEqual([
      GROUP_IDS.shop,
      prodEu,
      stagingShop,
      GROUP_IDS.local,
      devMaria,
      localSqlite,
      UNGROUPED,
      'scratch',
    ]);
    expect(rows.at(-2)).toMatchObject({ kind: 'ungrouped', depth: 1, count: 1, environments: ['local'] });
    expect(rows.at(-1)).toMatchObject({ depth: 2 });
  });

  it('collapses "Not in a group" like a group', () => {
    const rows = layoutTree([...FIXTURE_CONNECTIONS, scratch], FIXTURE_GROUPS, new Set([UNGROUPED]), ALL);
    expect(ids(rows).slice(-2)).toEqual([localSqlite, UNGROUPED]);
    expect(rows.at(-1)).toMatchObject({ expanded: false });
  });

  it('lists connections flat when there are no groups', () => {
    const rows = layoutTree([scratch], [], new Set(), ALL);
    expect(rows).toEqual([{ kind: 'connection', id: 'scratch', depth: 1, connection: scratch }]);
  });
});

describe('effectiveSafety', () => {
  it("is the connection's own level, or its environment's default", () => {
    const defaults = { ...DEFAULT_SAFE_MODE_LEVELS, local: 'off' as const };
    const prod = connection(prodEu, 'postgres', 'production', null, 0);
    const sqlite = connection(localSqlite, 'sqlite', 'local', null, 0);
    expect(effectiveSafety({ ...prod, safeMode: 'readOnly' }, defaults)).toBe('readOnly');
    expect(effectiveSafety(prod, defaults)).toBe('confirmWrites');
    expect(effectiveSafety(sqlite, defaults)).toBe('off');
  });
});

describe('environmentCounts', () => {
  it('counts the environments in use, most protected first', () => {
    expect(environmentCounts([...FIXTURE_CONNECTIONS, scratch])).toEqual([
      { environment: 'production', count: 1 },
      { environment: 'staging', count: 1 },
      { environment: 'development', count: 1 },
      { environment: 'local', count: 2 },
    ]);
  });
});

describe('engineBadge', () => {
  it('is two monochrome letters per engine, or the first two of an unknown id', () => {
    expect(['postgres', 'mysql', 'mariadb', 'sqlite', 'duckdb'].map(engineBadge)).toEqual([
      'PG',
      'MY',
      'MA',
      'LT',
      'DU',
    ]);
  });
});
