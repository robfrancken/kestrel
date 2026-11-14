import type { ConnectionDraft } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { scenarioFromSearch } from '../src';
import { projectView } from '../src/runtime/projects';
import { MOCK_SQL_FILE_PATHS, PROJECT_IDS } from '../src/testing';
import { ids, open, record, setup, until } from './helpers';

describe('scenarios', () => {
  it('reads ?scenario= from a query string', () => {
    expect(scenarioFromSearch('?scenario=huge')).toBe('huge');
    expect(scenarioFromSearch('?scenario=nope')).toBe('default');
    expect(scenarioFromSearch('')).toBe('default');
  });

  it('starts empty in the empty scenario', async () => {
    const { core, close } = setup({ scenario: 'empty' });
    expect(await core.connections.list()).toEqual({ connections: [], groups: [] });
    expect(await core.history.search({ limit: 10 })).toEqual([]);
    close();
  });

  it('has 10,000 tables and a 1,000,000-row table in the huge scenario', async () => {
    const { core, close } = setup({ scenario: 'huge' });
    await open(core, ids.prodEu);
    const bulk = await core.schema.objects({ connectionId: ids.prodEu, database: 'shop', schema: 'bulk' });
    expect(bulk).toHaveLength(10_000);
    const events = record(core, ['query.resultProgress', 'query.runFinished']);
    await core.query.run({
      connectionId: ids.prodEu,
      sessionKey: 'tab:h',
      sql: 'SELECT * FROM big_events',
      sqlOffset: 0,
    });
    await until(() => events.some((e) => e.name === 'query.runFinished'), 10_000);
    const last = events.filter((e) => e.name === 'query.resultProgress').at(-1)?.payload as {
      resultId: string;
      rowCount: number;
    };
    expect(last.rowCount).toBe(1_000_000);
    const info = await core.results.info({ resultId: last.resultId });
    expect(info.columns).toHaveLength(20);
    const { rows } = await core.results.rows({ resultId: last.resultId, offset: 999_999, limit: 5 });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.[0]).toEqual({ $t: 'bigint', v: '1000000' });
    close();
  }, 20_000);

  it('answers slowly in the slow scenario', async () => {
    const { core, close } = setup({ scenario: 'slow' });
    const t0 = Date.now();
    await core.drivers.list();
    expect(Date.now() - t0).toBeGreaterThanOrEqual(190);
    close();
  });

  it('fails queries and table pages in the errors scenario', async () => {
    const { core, close } = setup({ scenario: 'errors' });
    await open(core, ids.localSqlite);
    await expect(
      core.table.page({
        ref: { connectionId: ids.localSqlite, database: 'main', schema: null, name: 'orders', kind: 'table' },
        filters: null,
        sort: [],
        offset: 0,
        limit: 10,
      }),
    ).rejects.toMatchObject({ code: 'QUERY_ERROR', engineCode: '42501' });
    close();
  });
});

// WP 5.1 (plan §5.3): drivers from outside {brand}, one served by the SQLite mock and one it can't use.
describe('external drivers', () => {
  const csvDraft: ConnectionDraft = {
    name: 'sales',
    engine: 'csv',
    groupId: null,
    color: null,
    environment: 'development',
    safeMode: 'default',
    host: null,
    port: null,
    socketPath: null,
    database: null,
    user: null,
    file: '/data/sales',
    ssl: { mode: 'disable', caFile: null, certFile: null, keyFile: null },
    ssh: null,
    options: {},
    secretPolicy: {},
  };

  it('default scenario lists the built-in drivers only', async () => {
    const { core, close } = setup();
    const drivers = await core.drivers.list();
    expect(drivers.map((d) => d.engine)).not.toContain('csv');
    expect(drivers.every((d) => d.external === undefined && d.unavailable === undefined)).toBe(true);
    await expect(core.connections.save({ draft: csvDraft })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    close();
  });

  it('externalDrivers lists csv and an unavailable legacy-x', async () => {
    const { core, close } = setup({ scenario: 'externalDrivers' });
    const drivers = await core.drivers.list();
    expect(drivers.find((d) => d.engine === 'csv')).toMatchObject({
      external: { driverId: 'csv-files', version: '0.1.0' },
    });
    expect(drivers.find((d) => d.engine === 'csv')?.unavailable).toBeUndefined();
    expect(drivers.find((d) => d.engine === 'legacy-x')).toMatchObject({
      external: { driverId: 'legacy-x', version: '2.0.0' },
      unavailable: { reason: 'protocol' },
    });
    expect(drivers.filter((d) => d.external === undefined)).toHaveLength(drivers.length - 2);
    close();
  });

  it('connects the csv driver through the SQLite mock', async () => {
    const { core, close } = setup({ scenario: 'externalDrivers' });
    const saved = await core.connections.save({ draft: csvDraft });
    const info = await core.connections.open({ id: saved.id });
    expect(info).toMatchObject({
      engine: 'csv',
      serverVersion: 'CSV files 0.1.0',
      capabilities: { backup: null },
    });
    expect(await core.schema.databases({ connectionId: saved.id })).toEqual(['main']);
    close();
  });

  it('refuses to connect the unavailable driver with UNSUPPORTED', async () => {
    const { core, close } = setup({ scenario: 'externalDrivers' });
    const saved = await core.connections.save({ draft: { ...csvDraft, name: 'old', engine: 'legacy-x' } });
    await expect(core.connections.open({ id: saved.id })).rejects.toMatchObject({ code: 'UNSUPPORTED' });
    close();
  });
});

describe('jobs', () => {
  it('reports export progress at most 4 times a second, then finishes', async () => {
    const { core, close } = setup();
    await open(core, ids.localSqlite);
    const events = record(core, ['job.progress', 'job.finished']);
    const t0 = Date.now();
    const { jobId } = await core.transfer.export({
      source: {
        kind: 'table',
        ref: { connectionId: ids.localSqlite, database: 'main', schema: null, name: 'orders', kind: 'table' },
        filters: null,
        sort: [],
      },
      format: 'csv',
      options: {},
      filePath: '/tmp/orders.csv',
    });
    await until(() => events.some((e) => e.name === 'job.finished'));
    const progress = events.filter((e) => e.name === 'job.progress');
    expect(progress.length / ((Date.now() - t0) / 1000)).toBeLessThanOrEqual(4.5);
    expect(events.at(-1)?.payload).toMatchObject({ jobId, status: 'ok', outputPath: '/tmp/orders.csv' });
    expect((await core.jobs.list())[0]).toMatchObject({ jobId, status: 'ok', processed: 2000, total: 2000 });
    close();
  });

  it('asks before restoring into production', async () => {
    const { core, close } = setup();
    await open(core, ids.prodEu);
    const restore = await core.transfer.restore({
      connectionId: ids.prodEu,
      database: 'shop',
      filePath: '/b.sql',
      options: { clean: true, createDatabase: false, stopOnError: true, extraArgs: [] },
    });
    expect(restore).toMatchObject({ status: 'needsConfirmation', requireTypedName: true });
    close();
  });

  it('refuses to replace an open SQLite file, as the core does, and replaces a closed one', async () => {
    const { core, close } = setup();
    const params = {
      connectionId: ids.localSqlite,
      database: null,
      filePath: '/b.sqlite',
      options: { clean: false, createDatabase: false, stopOnError: true, extraArgs: [] },
    };
    await open(core, ids.localSqlite);
    await expect(core.transfer.restore(params)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await core.connections.close({ id: ids.localSqlite });
    expect(await core.transfer.restore(params)).toHaveProperty('jobId');
    close();
  });
});

describe('the projects scenario', () => {
  it('seeds three Projects, one with a missing folder and one with an invalid file, and a Server', () => {
    const { mock, close } = setup({ scenario: 'projects' });
    const projects = [...mock.state.projectRecords.values()].map((record) => projectView(mock.state, record));
    expect(projects).toHaveLength(3);
    expect(projects.filter((p) => p.missing)).toHaveLength(1);
    expect(projects.filter((p) => p.fileState === 'invalid').map((p) => p.fileError?.line)).toEqual([4]);
    const shop = projects.find((p) => p.id === PROJECT_IDS.shop);
    expect(shop).toMatchObject({ fileState: 'ok', missing: false, detected: { laravel: true } });
    expect(shop?.environments.map((e) => e.key)).toEqual(['local', 'staging', 'production']);
    expect([...mock.state.savedServers.values()].map((s) => s.name)).toEqual(['shop-prod']);
    expect(mock.state.projectLinks).toContainEqual(
      expect.objectContaining({ projectId: PROJECT_IDS.shop, environmentKey: 'production', kind: 'server' }),
    );
    close();
  });

  it('starts other scenarios without Projects or Servers', () => {
    const { mock, close } = setup();
    expect(mock.state.projectRecords.size).toBe(0);
    expect(mock.state.savedServers.size).toBe(0);
    close();
  });
});

describe('the files scenario', () => {
  it('seeds monthly, orders and customers in /mock/project/queries, each in its own encoding', async () => {
    const { core, close } = setup({ scenario: 'files' });
    const read = await Promise.all(MOCK_SQL_FILE_PATHS.map((path) => core.sqlFiles.read({ path })));
    expect(read.map((file) => [file.path, file.encoding, file.eol])).toEqual([
      ['/mock/project/queries/monthly.sql', 'utf8', 'lf'],
      ['/mock/project/queries/orders.sql', 'utf8', 'crlf'],
      ['/mock/project/queries/customers.sql', 'utf8bom', 'lf'],
    ]);
    expect(read.every((file) => file.text.endsWith(';\n'))).toBe(true);
    close();
  });

  it('starts other scenarios without SQL files', async () => {
    const { core, close } = setup();
    expect(await core.sqlFiles.stat({ paths: [...MOCK_SQL_FILE_PATHS] })).toEqual(
      MOCK_SQL_FILE_PATHS.map((path) => ({ path, exists: false })),
    );
    close();
  });
});
