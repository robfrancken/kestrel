import type { ConnectParams } from '@suite/driver-api';
import { describe, expect, it } from 'vitest';

import { profileOf } from '../src/profiles';
import { postgresProfile } from '../src/profiles/postgres';

// Engine profiles (WP 5.6 plan §2.1): Postgres's is today's driver, unchanged.

const params = (overrides: Partial<ConnectParams> = {}): ConnectParams => ({
  host: 'db.example.com',
  port: 5432,
  socketPath: null,
  user: 'ada',
  password: 'pw',
  database: 'shop',
  file: null,
  ssl: { mode: 'disable', ca: null, cert: null, key: null, servername: null },
  options: {},
  readOnly: false,
  applicationName: 'TestApp',
  connectTimeoutMs: 5000,
  statementTimeoutMs: null,
  ...overrides,
});

describe('profileOf', () => {
  it('gives the fallback’s profile without a server', () => {
    expect(profileOf(null, 'postgres').id).toBe('postgres');
  });

  it('gives the profile the server’s flavor names, and the fallback’s for a flavor without one', () => {
    // PR 3 registers only Postgres's profile; PRs 4 and 5 expect their own here.
    expect(
      profileOf(
        { version: 'CockroachDB CCL v25.4.18', versionNumber: 250418, flavor: 'cockroachdb' },
        'postgres',
      ).id,
    ).toBe('postgres');
    expect(profileOf({ version: '18.0', versionNumber: 180000, flavor: null }, 'postgres')).toBe(
      postgresProfile,
    );
  });
});

describe('postgresProfile', () => {
  it('starts sessions with the startup packet’s -c settings, statement_timeout included', () => {
    expect(postgresProfile.startup(params())).toEqual({
      options: ['-c DateStyle=ISO,MDY', '-c IntervalStyle=postgres', '-c bytea_output=hex'],
      afterConnect: [],
      statementTimeoutAtStartup: true,
    });
    const all = postgresProfile.startup(
      params({ options: { search_path: 'app, public', timezone: 'Europe/Amsterdam' }, readOnly: true }),
    );
    expect(all.options).toEqual([
      '-c DateStyle=ISO,MDY',
      '-c IntervalStyle=postgres',
      '-c bytea_output=hex',
      '-c search_path=app,\\ public',
      '-c TimeZone=Europe/Amsterdam',
      '-c default_transaction_read_only=on',
    ]);
  });

  it('reads the facts the session and the dialect need', () => {
    for (const fact of [
      'pg_backend_pid()::text AS pid',
      "current_setting('server_version') AS version",
      "current_setting('server_version_num') AS version_num",
      "current_setting('standard_conforming_strings') AS standard_strings",
      'current_database() AS database',
      "current_setting('scram_iterations', true) AS scram_iterations",
    ])
      expect(postgresProfile.factsSql).toContain(fact);
    expect(
      postgresProfile.serverInfo({
        pid: '4101',
        version: '18.0',
        version_num: '180000',
        standard_strings: 'on',
        database: 'shop',
        scram_iterations: null,
      }),
    ).toEqual({
      version: 'PostgreSQL 18.0',
      versionNumber: 180000,
      flavor: null,
      standardStrings: true,
      scramIterations: null,
    });
  });

  it('is today’s driver: one json_agg cell per catalog query, and Postgres’s dialect', () => {
    expect(postgresProfile).toMatchObject({ id: 'postgres', catalogRows: 'json' });
    expect(postgresProfile.info.engine).toBe('postgres');
    expect(postgresProfile.dialect(null)).toMatchObject({ engine: 'postgres', sqlToolsDialect: 'postgres' });
  });
});
