import { CAPTURE_REDACTED } from '@suite/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import { snapshotsApi } from '#core/snapshots/api';
import { windowA } from '../runtime/fakes';
import { server, type Server } from './live';
import { liveTransfer } from './transfer-live';

// Capture and snapshot design §10.3 and §14 (WP 13.19b), against the Docker test databases (`pnpm test:env:up`): a
// step's changes on a branch site's database, by key, on each engine. The text key is in the server's own collation
// (case-insensitive on MySQL and MariaDB, the database's locale on Postgres), and the snapshot reads it in byte order,
// so the merge sees one new row and nothing else; a secret column reads [redacted]; a keyless table gives its count.
// Run by the dev run.

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup().catch(() => undefined);
});

const SETUP: Record<Server['engine'], string[]> = {
  postgres: [
    'CREATE TABLE customers (id integer PRIMARY KEY, name text NOT NULL, password text)',
    "INSERT INTO customers VALUES (1, 'Ada', 'h1'), (2, 'Bo', 'h2'), (3, 'Cy', 'h3')",
    'CREATE TABLE tags (name text PRIMARY KEY, n integer)',
    "INSERT INTO tags VALUES ('b', 1), ('A', 2), ('é', 3), ('Z', 4)",
    'CREATE TABLE visits (at timestamptz DEFAULT now())',
    'INSERT INTO visits DEFAULT VALUES',
  ],
  mysql: [
    'CREATE TABLE customers (id int PRIMARY KEY, name varchar(100) NOT NULL, password varchar(100))',
    "INSERT INTO customers VALUES (1, 'Ada', 'h1'), (2, 'Bo', 'h2'), (3, 'Cy', 'h3')",
    'CREATE TABLE tags (name varchar(20) PRIMARY KEY, n int)',
    "INSERT INTO tags VALUES ('b', 1), ('A', 2), ('é', 3), ('Z', 4)",
    'CREATE TABLE visits (at datetime DEFAULT CURRENT_TIMESTAMP)',
    'INSERT INTO visits () VALUES ()',
  ],
  mariadb: [
    'CREATE TABLE customers (id int PRIMARY KEY, name varchar(100) NOT NULL, password varchar(100))',
    "INSERT INTO customers VALUES (1, 'Ada', 'h1'), (2, 'Bo', 'h2'), (3, 'Cy', 'h3')",
    'CREATE TABLE tags (name varchar(20) PRIMARY KEY, n int)',
    "INSERT INTO tags VALUES ('b', 1), ('A', 2), ('é', 3), ('Z', 4)",
    'CREATE TABLE visits (at datetime DEFAULT CURRENT_TIMESTAMP)',
    'INSERT INTO visits () VALUES ()',
  ],
};

const STEP = [
  "UPDATE customers SET name = 'Bob', password = 'h9' WHERE id = 2",
  'DELETE FROM customers WHERE id = 3',
  "INSERT INTO customers VALUES (4, 'Di', 'h4')",
  "INSERT INTO tags VALUES ('a2', 5)",
];

describe.each([server('pg18'), server('mysql84'), server('mariadb118')])(
  'rows snapshots on $label',
  (target) => {
    it('diffs a step by key, text keys in byte order, secrets redacted, a keyless table by count', async () => {
      const t = await liveTransfer(target);
      cleanups.push(t.cleanup);
      await t.sql(...SETUP[target.engine]);
      // The test database as a branch site's own, which is all a rows snapshot reads.
      t.store.sites.insert({
        name: 'shop · feature',
        slug: 'feature-shop',
        rootPath: '/nonexistent/feature',
        projectId: null,
        environmentKey: null,
        phpSetting: '',
        processes: {},
        branch: {
          name: 'feature',
          slug: 'feature',
          ref: 'feature',
          head: { sha: 'a'.repeat(40), subject: 'Work', fetchedAt: null },
          mainSiteId: 'main',
          worktreePath: '/nonexistent/feature',
          database: {
            engine: target.engine,
            name: t.database,
            connectionId: 'db',
            file: null,
            createdBy: 'sites',
          },
          run: null,
        },
      });
      const api = snapshotsApi(t.services);
      const into = { connectionId: 'db', database: t.database };
      const signal = new AbortController().signal;

      const { snapshotId: before } = await api.rows(into, windowA, signal);
      await t.sql(...STEP, 'INSERT INTO visits (at) VALUES (CURRENT_TIMESTAMP)');
      const { snapshotId: after } = await api.rows(into, windowA, signal);
      const diff = await api.diff(before, after, signal);

      expect(diff.omittedTables).toBe(0);
      expect(diff.tables).toEqual([
        {
          name: 'customers',
          inserted: [{ id: 4, name: 'Di', password: CAPTURE_REDACTED }],
          updated: [
            {
              key: { id: 2 },
              changes: {
                name: { from: 'Bo', to: 'Bob' },
                password: { from: CAPTURE_REDACTED, to: CAPTURE_REDACTED },
              },
            },
          ],
          deleted: [{ id: 3, name: 'Cy', password: CAPTURE_REDACTED }],
          omitted: 0,
          keyless: false,
        },
        {
          name: 'tags',
          inserted: [{ name: 'a2', n: 5 }],
          updated: [],
          deleted: [],
          omitted: 0,
          keyless: false,
        },
        { name: 'visits', inserted: [], updated: [], deleted: [], omitted: 1, keyless: true },
      ]);
    });
  },
);
