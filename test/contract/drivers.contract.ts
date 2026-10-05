import { expect } from 'vitest';

import { contract } from './_harness';

// drivers.* (spec 02 §5.2). Owner: WP 1.6 (spec 02 §6.4). The core answers from its driver registry.

const EXPECTED = {
  postgres: {
    defaultPort: 5432,
    urlSchemes: ['postgres', 'postgresql'],
    fileExtensions: [],
    schemas: true,
    multipleDatabases: true,
    transactionalDdl: true,
    returning: 'full',
  },
  mysql: {
    defaultPort: 3306,
    urlSchemes: ['mysql'],
    fileExtensions: [],
    schemas: false,
    multipleDatabases: true,
    transactionalDdl: false,
    returning: 'none',
  },
  mariadb: {
    defaultPort: 3306,
    urlSchemes: ['mariadb'],
    fileExtensions: [],
    schemas: false,
    multipleDatabases: true,
    transactionalDdl: false,
    returning: 'insertDelete',
  },
  sqlite: {
    defaultPort: null,
    urlSchemes: ['sqlite'],
    fileExtensions: ['sqlite', 'sqlite3', 'db', 'db3'],
    schemas: false,
    multipleDatabases: false,
    transactionalDdl: true,
    returning: 'full',
  },
} as const;

contract('drivers', ({ test }) => {
  test('lists the four built-in engines', async ({ core }) => {
    const drivers = await core.drivers.list();
    expect(drivers.map((d) => d.engine).sort()).toEqual(['mariadb', 'mysql', 'postgres', 'sqlite']);
  });

  test('describes each engine’s ports, URL schemes, files and capabilities', async ({ core }) => {
    for (const driver of await core.drivers.list()) {
      const expected = EXPECTED[driver.engine as keyof typeof EXPECTED];
      expect(driver, driver.engine).toMatchObject({
        defaultPort: expected.defaultPort,
        urlSchemes: expected.urlSchemes,
        fileExtensions: expected.fileExtensions,
        capabilities: {
          schemas: expected.schemas,
          multipleDatabases: expected.multipleDatabases,
          transactionalDdl: expected.transactionalDdl,
          returning: expected.returning,
        },
      });
    }
  });

  test('offers the connection fields each engine needs', async ({ core }) => {
    const keys = Object.fromEntries(
      (await core.drivers.list()).map((d) => [d.engine, d.fields.map((f) => f.key)]),
    );
    expect(keys['postgres']).toEqual(
      expect.arrayContaining(['host', 'port', 'database', 'user', 'password']),
    );
    expect(keys['mysql']).toEqual(expect.arrayContaining(['host', 'port', 'user', 'password', 'socketPath']));
    expect(keys['sqlite']).toEqual(expect.arrayContaining(['file']));
    expect(keys['sqlite']).not.toContain('host');
  });
});
