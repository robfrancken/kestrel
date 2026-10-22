import { runConformanceSuite } from '@suite/driver-api/conformance';
import { splitStatements } from '@suite/sql-tools';
import { afterAll } from 'vitest';

import { createLibsqlFixture } from './conformance.fixture';
import { createFakeSqld, fakeSleepSql } from './support/fake-sqld';
import { TOKEN } from './support/params';

// The shared driver conformance suite (spec 02 §7.6, WP 5.7 plan §2.15) against the fake libSQL server: no Docker,
// `pnpm test:integration packages/driver-libsql`. The run against a real libSQL server is sqld.conformance.test.ts,
// which the dev run's test environment serves.

const fake = createFakeSqld({ token: TOKEN });
afterAll(() => fake.close());

runConformanceSuite(
  createLibsqlFixture({
    params: {
      host: '127.0.0.1',
      port: 8080,
      ssl: { mode: 'disable', ca: null, cert: null, key: null, servername: null },
      password: TOKEN,
      fetch: (url, init) => fake.fetch(url, init),
    },
    createNamespace: (name) => Promise.resolve(fake.createNamespace(name)),
    dropNamespace: (name) => Promise.resolve(fake.dropNamespace(name)),
    sleepSql: (seconds) => fakeSleepSql(seconds * 1000),
  }),
  {
    env: { label: 'fake sqld', host: '127.0.0.1', port: 8080, user: null, password: TOKEN, tempDir: null },
    databaseName: `conformance_${process.pid}`,
    introspectionStatements: true,
    fetch: true,
    splitStatements: (sql) => splitStatements(sql, 'sqlite').map((statement) => statement.text),
    skip: {
      notices: 'SQLite raises no notices',
      timestamps: 'SQLite has no session time zone',
    },
  },
);
