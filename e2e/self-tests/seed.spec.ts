import { expect, test } from '../fixtures/app';
import { userFolder } from '../fixtures/dialogs';
import { enforcedRequirements, requiredFromEnv, unmetRequirements } from '../requires';
import {
  mysqlConnection,
  postgresConnection,
  sqliteConnection,
  sshPostgresConnection,
} from '../seed/connections';
import { loadFixture, querySql, runSql } from '../seed/fixtures';
import { answerHostKeys } from '../seed/host-keys';

// Seeding helpers and requirement skips (WP 2.9 items 2 and 4, acceptance criterion 3).

test('a SQLite connection on a picked file, with the fixture loaded', async ({ core, pick }) => {
  const connection = await sqliteConnection(core, pick);
  // The test's own folder for picked files: the core refuses the app's data folder (ROB-121).
  expect(connection.file?.startsWith(userFolder())).toBe(true);
  await loadFixture(core, connection.id, 'sqlite');
  expect(await querySql(core, connection.id, 'SELECT COUNT(*) FROM suite_customers')).toEqual([[3]]);
});

for (const engine of ['postgres', 'mysql'] as const) {
  test.describe(`a ${engine} test database`, () => {
    test.use({ requires: [engine] });

    test('is created per test, gets the fixture, and is dropped afterwards', async ({ core, databases }) => {
      const { name, connection } = await databases.create(engine, 'e2e_seed');
      expect(name).toMatch(/^suite_\d{10}[a-z0-9]{4}_e2e_seed$/);
      await loadFixture(core, connection.id, engine);
      expect(await querySql(core, connection.id, 'SELECT COUNT(*) AS n FROM suite_customers')).toEqual([[3]]);
      await databases.dropAll();
      const admin = engine === 'postgres' ? await postgresConnection(core) : await mysqlConnection(core);
      const list =
        engine === 'postgres'
          ? 'SELECT datname FROM pg_database'
          : 'SELECT schema_name FROM information_schema.schemata';
      const names = (await querySql(core, admin.id, list)).map((row) => row[0]);
      expect(names).not.toContain(name);
    });
  });
}

test.describe('the Docker bastions', () => {
  test.use({ requires: ['ssh'] });

  test('have their host keys checked and accepted on the way to pg-private', async ({ core, pick }) => {
    const accepted = await answerHostKeys(core);
    try {
      const connection = await sshPostgresConnection(core, pick);
      await core.connections.open({ id: connection.id });
      expect(await querySql(core, connection.id, 'SELECT 1')).toEqual([[1]]);
      expect(accepted.hosts()).toEqual(['127.0.0.1:22022', 'bastion-b:22']);
    } finally {
      accepted.stop();
    }
  });
});

test.describe('requirements', () => {
  test('name what is missing, or nothing', () => {
    const available = new Set(['sqlite', 'postgres'] as const);
    expect(unmetRequirements(['sqlite'], available)).toBeNull();
    expect(unmetRequirements(['postgres', 'ssh'], available)).toBe(
      'Needs ssh, which is not available here (see e2e/README.md).',
    );
  });

  test('listed in E2E_REQUIRE fail instead of skipping', () => {
    const available = new Set(['sqlite'] as const);
    expect(requiredFromEnv({ E2E_REQUIRE: 'postgres, ssh' })).toEqual(['postgres', 'ssh']);
    expect(enforcedRequirements(['mysql'], available, ['postgres'])).toBeNull();
    expect(enforcedRequirements(['postgres'], available, ['postgres'])).toMatch(/E2E_REQUIRE lists postgres/);
  });
});

test.describe('parallel tests', () => {
  test.describe.configure({ mode: 'parallel' });

  for (const name of ['left', 'right']) {
    test(`do not see each other's data (${name})`, async ({ core, pick }) => {
      const connection = await sqliteConnection(core, pick, { name });
      await loadFixture(core, connection.id, 'sqlite');
      await runSql(
        core,
        connection.id,
        `INSERT INTO suite_customers (id, email, name) VALUES (99, '${name}@x', '${name}')`,
      );
      const { connections } = await core.connections.list();
      expect(connections.map((item) => item.name)).toEqual([name]);
      expect(await querySql(core, connection.id, 'SELECT name FROM suite_customers WHERE id = 99')).toEqual([
        [name],
      ]);
    });
  }
});
