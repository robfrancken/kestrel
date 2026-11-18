import { EventEmitter } from 'node:events';

import { DriverInfoSchema } from '@suite/contracts';
import type { ConnectParams, DriverSession } from '@suite/driver-api';
import type pg from 'pg';
import { describe, expect, it, vi } from 'vitest';

import { cockroachdbDescriptor, descriptorFor, postgresDescriptor } from '#driver-postgres/descriptor';
import { PROFILES, profileOf, profilesFor } from '#driver-postgres/profiles';
import { cockroachdbProfile } from '#driver-postgres/profiles/cockroachdb';
import { mapCockroachError } from '#driver-postgres/profiles/cockroachdb/errors';
import { postgresProfile } from '#driver-postgres/profiles/postgres';
import type { PostgresProfile } from '#driver-postgres/profiles/types';
import { PostgresSession } from '#driver-postgres/session';
import { parsePostgresUrl } from '#driver-postgres/url';

// CockroachDB's profile (WP 5.6 plan §2.2, Task 4.1): its connection form, facts, capabilities, errors and cancel.

const params = (overrides: Partial<ConnectParams> = {}): ConnectParams => ({
  host: 'db.example.com',
  port: 26257,
  socketPath: null,
  user: 'ada',
  password: 'pw',
  database: 'defaultdb',
  file: null,
  ssl: { mode: 'require', ca: null, cert: null, key: null, servername: null },
  options: { search_path: 'app', timezone: 'UTC' },
  readOnly: true,
  applicationName: 'TestApp',
  connectTimeoutMs: 5000,
  statementTimeoutMs: 1500,
  ...overrides,
});

const FACTS = {
  pid: '14d2355b9cccbca50000000000000001',
  version: '13.0.0',
  version_num: '130000',
  standard_strings: 'on',
  database: 'defaultdb',
  scram_iterations: null,
  crdb_version: 'CockroachDB CCL v25.4.18 (aarch64-unknown-linux-gnu, built 2026/09/01 12:00:00, go1.23.12)',
};

/** A pg.Client that answers the facts query, and records what it was asked. */
function fakeClient(facts: Record<string, string | null> = FACTS) {
  const queries: string[] = [];
  const client = Object.assign(new EventEmitter(), {
    connection: new EventEmitter(),
    query: (text: string) => {
      queries.push(text);
      return Promise.resolve({ rows: [facts] });
    },
    end: () => Promise.resolve(),
  });
  return { client: client as unknown as pg.Client, queries };
}

describe('cockroachdbDescriptor', () => {
  it('has a CockroachDB connection form on port 26257 and the cockroachdb URL scheme', () => {
    const { info } = cockroachdbDescriptor;
    expect(DriverInfoSchema.parse(info)).toEqual(info);
    expect(info).toMatchObject({
      engine: 'cockroachdb',
      displayName: 'CockroachDB',
      icon: 'cockroachdb',
      defaultPort: 26257,
      urlSchemes: ['cockroachdb'],
      fileExtensions: [],
    });
    expect(info.fields.find((field) => field.key === 'port')?.defaultValue).toBe(26257);
    expect(info.fields.find((field) => field.key === 'database')?.placeholder).toBe('defaultdb');
    expect(info.fields.map((field) => field.key)).toEqual(postgresDescriptor.info.fields.map((f) => f.key));
  });

  it('declares what CockroachDB can do: schema changes one at a time, savepoints, no backup tools', () => {
    const capabilities = cockroachdbDescriptor.capabilitiesFor({
      version: 'CockroachDB CCL v25.4.18',
      versionNumber: 250418,
      flavor: 'cockroachdb',
    });
    expect(capabilities).toEqual(cockroachdbDescriptor.info.capabilities);
    expect(capabilities).toMatchObject({
      transactionalDdl: false,
      returning: 'full',
      savepoints: true,
      backup: null,
      features: ['explainPlan', 'explainAnalyze', 'processList', 'killProcess', 'serverVariables'],
    });
    expect(capabilities.objectKinds).not.toContain('partition');
    expect(capabilities.objectKinds).not.toContain('foreignTable');
    expect(capabilities.objectKinds).toEqual(
      expect.arrayContaining(['table', 'view', 'sequence', 'trigger']),
    );
    expect(capabilities).not.toHaveProperty('security');
  });

  it('declares only the admin methods its features name', () => {
    for (const method of ['explainPlan', 'processList', 'serverVariables'] as const)
      expect(typeof cockroachdbDescriptor[method], method).toBe('function');
    for (const method of ['locks', 'serverStatus', 'principals', 'currentAccount', 'privileges'] as const)
      expect(cockroachdbDescriptor, method).not.toHaveProperty(method);
  });

  it('parses cockroachdb:// URLs as CockroachDB connections, on port 26257 by default', () => {
    expect(parsePostgresUrl('cockroachdb://u@h/db?sslmode=verify-full').draft).toMatchObject({
      engine: 'cockroachdb',
      host: 'h',
      port: 26257,
      user: 'u',
      database: 'db',
      ssl: { mode: 'verify-full' },
    });
    expect(parsePostgresUrl('postgresql://u@h:26257/db').draft).toMatchObject({ engine: 'postgres' });
    expect(cockroachdbDescriptor.parseUrl('cockroachdb://h:26258').draft).toMatchObject({ port: 26258 });
  });
});

describe('cockroachdbProfile', () => {
  it('starts sessions with Postgres’s startup settings', () => {
    expect(cockroachdbProfile.startup(params())).toEqual(postgresProfile.startup(params()));
  });

  it('asks for the session id as the backend, and for crdb_version', () => {
    expect(cockroachdbProfile.factsSql).toContain("current_setting('session_id') AS pid");
    expect(cockroachdbProfile.factsSql).toContain("current_setting('crdb_version') AS crdb_version");
    expect(cockroachdbProfile.factsSql).not.toContain('pg_backend_pid');
  });

  it('reads its version from crdb_version, and strings as standard', () => {
    expect(cockroachdbProfile.serverInfo(FACTS)).toEqual({
      version: 'CockroachDB CCL v25.4.18',
      versionNumber: 250418,
      flavor: 'cockroachdb',
      standardStrings: true,
      scramIterations: null,
    });
    expect(
      cockroachdbProfile.serverInfo({ ...FACTS, crdb_version: 'CockroachDB OSS v24.3.37' }),
    ).toMatchObject({
      version: 'CockroachDB OSS v24.3.37',
      versionNumber: 240337,
    });
    expect(cockroachdbProfile.serverInfo({ ...FACTS, crdb_version: 'something else' })).toMatchObject({
      versionNumber: null,
    });
  });

  it('has CockroachDB’s own dialect', () => {
    expect(cockroachdbProfile.dialect(null)).toMatchObject({
      engine: 'cockroachdb',
      sqlToolsDialect: 'cockroachdb',
    });
  });

  it('cancels with the protocol’s CancelRequest, running no SQL', async () => {
    const { client, queries } = fakeClient();
    const session = await PostgresSession.start(client, cockroachdbProfile);
    const cancelByProtocol = vi.spyOn(session, 'cancelByProtocol').mockResolvedValue();
    const connectAux = vi.fn<() => Promise<DriverSession>>();
    await cockroachdbProfile.cancel(session, connectAux);
    expect(cancelByProtocol).toHaveBeenCalledTimes(1);
    expect(connectAux).not.toHaveBeenCalled();
    expect(queries).toEqual([cockroachdbProfile.factsSql]);
  });
});

describe('mapCockroachError', () => {
  const server = (code: string, message: string) =>
    Object.assign(new Error(message), { code, severity: 'ERROR' });

  it('asks for a retried transaction to be run again', () => {
    const error = mapCockroachError(
      server('40001', 'restart transaction: TransactionRetryWithProtoRefreshError: …'),
      'UPDATE t SET a = 1',
    );
    expect(error).toMatchObject({
      code: 'QUERY_ERROR',
      engineCode: '40001',
      retryable: true,
      hint: 'CockroachDB asked for this transaction to be retried. Run it again.',
    });
    expect(error.message).toMatch(/^restart transaction/);
  });

  it('tells a cancel from a timeout by the message, since another session’s cancel says no "user request"', () => {
    expect(mapCockroachError(server('57014', 'query execution canceled'), 'SELECT 1')).toMatchObject({
      code: 'CANCELLED',
    });
    for (const message of [
      'query execution canceled due to statement timeout',
      'query execution canceled due to transaction timeout',
    ])
      expect(mapCockroachError(server('57014', message), 'SELECT 1')).toMatchObject({ code: 'TIMEOUT' });
    expect(
      mapCockroachError(
        server('57014', 'query execution canceled due to statement timeout'),
        'SELECT 1',
        true,
      ),
    ).toMatchObject({ code: 'CANCELLED' });
  });

  it('is Postgres’s otherwise', () => {
    expect(mapCockroachError(server('42P01', 'relation "t" does not exist'), 'SELECT 1')).toMatchObject({
      code: 'QUERY_ERROR',
      retryable: false,
    });
  });
});

// The review of #428, for PR 4: one source for the session's flavor, and descriptors that know only the profiles
// detection can pick for their engine.
describe('a session’s flavor', () => {
  it('is the profile’s id, whatever its serverInfo says, and null for Postgres', async () => {
    const lying: PostgresProfile = {
      ...cockroachdbProfile,
      serverInfo: (facts) => ({ ...cockroachdbProfile.serverInfo(facts), flavor: null }),
    };
    expect((await PostgresSession.start(fakeClient().client, lying)).server.flavor).toBe('cockroachdb');
    const postgres: PostgresProfile = {
      ...postgresProfile,
      serverInfo: (facts) => ({ ...postgresProfile.serverInfo(facts), flavor: 'cockroachdb' }),
    };
    expect((await PostgresSession.start(fakeClient().client, postgres)).server.flavor).toBeNull();
  });
});

describe('profiles and descriptors', () => {
  it('registers CockroachDB’s profile, which a CockroachDB server’s flavor names', () => {
    expect(PROFILES).toContain(cockroachdbProfile);
    expect(
      profileOf(
        { version: 'CockroachDB CCL v25.4.18', versionNumber: 250418, flavor: 'cockroachdb' },
        'postgres',
      ),
    ).toBe(cockroachdbProfile);
  });

  it('gives each engine only the profiles detection can pick for it', () => {
    expect(profilesFor('postgres')).toEqual([postgresProfile, cockroachdbProfile]);
    expect(profilesFor('cockroachdb')).toEqual([cockroachdbProfile]);
    expect(profilesFor('redshift').map((profile) => profile.id)).toEqual(['redshift']);
  });

  it('serves a CockroachDB connection with CockroachDB’s own methods, never dispatching to Postgres’s', () => {
    expect(descriptorFor('cockroachdb')).toMatchObject({
      info: cockroachdbProfile.info,
      createDialect: cockroachdbProfile.dialect,
      cancel: cockroachdbProfile.cancel,
      capabilitiesFor: cockroachdbProfile.capabilitiesFor,
      ...cockroachdbProfile.admin,
    });
  });

  it('serves a PostgreSQL connection that reached CockroachDB with CockroachDB’s methods', async () => {
    const crdb = { version: 'CockroachDB CCL v25.4.18', versionNumber: 250418, flavor: 'cockroachdb' };
    expect(postgresDescriptor.info).toBe(postgresProfile.info);
    expect(postgresDescriptor.createDialect(crdb).engine).toBe('cockroachdb');
    expect(postgresDescriptor.createDialect(null).engine).toBe('postgres');
    expect(postgresDescriptor.capabilitiesFor(crdb).transactionalDdl).toBe(false);
    await expect(postgresDescriptor.locks?.({ server: crdb } as DriverSession)).rejects.toMatchObject({
      code: 'UNSUPPORTED',
    });
  });
});
