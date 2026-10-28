import type { ConnectParams } from '@suite/driver-api';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { applySettings, connectPostgres, pgClientConfig } from '../src/connect';
import { PROFILES, profileNamed } from '../src/profiles';
import { detectProfile } from '../src/profiles/detect';
import { cockroachdbProfile } from '../src/profiles/cockroachdb';
import { postgresProfile } from '../src/profiles/postgres';
import type { PostgresProfile, ProfileId } from '../src/profiles/types';

// Which profile a session gets (WP 5.6 plan §2.1): the saved engine's, except that a PostgreSQL connection to
// CockroachDB takes CockroachDB's, and a PostgreSQL↔Redshift mismatch refuses to connect. Detection never loosens the
// gate.

/** What the fake pg.Client does: the ParameterStatus messages it sends while connecting, and what it was asked. */
const server = vi.hoisted(() => ({
  parameters: {},
  queries: [] as { text: string; values: unknown[] | undefined }[],
  configs: [] as Record<string, unknown>[],
  clients: [] as { connection: import('node:events').EventEmitter }[],
  connectError: null as Error | null,
  ended: 0,
}));

vi.mock('pg', async (importOriginal) => {
  const actual = await importOriginal<typeof import('pg')>();
  const { EventEmitter } = await import('node:events');
  const FACTS = {
    pid: '4101',
    version: '13.0.0',
    version_num: '130000',
    standard_strings: 'on',
    database: 'shop',
    scram_iterations: null,
  };
  class Client extends EventEmitter {
    readonly connection = new EventEmitter();
    constructor(config: Record<string, unknown>) {
      super();
      server.configs.push(config);
      server.clients.push(this);
    }
    connect(): Promise<void> {
      if (server.connectError) return Promise.reject(server.connectError);
      for (const [parameterName, parameterValue] of Object.entries(server.parameters))
        this.connection.emit('parameterStatus', { parameterName, parameterValue });
      return Promise.resolve();
    }
    query(text: string, values?: unknown[]): Promise<{ rows: unknown[] }> {
      server.queries.push({ text, values });
      return Promise.resolve({ rows: [FACTS] });
    }
    end(): Promise<void> {
      server.ended++;
      return Promise.resolve();
    }
  }
  return { ...actual, default: { ...actual.default, Client } };
});

afterEach(() => {
  server.parameters = {};
  server.queries = [];
  server.configs = [];
  server.clients = [];
  server.connectError = null;
  server.ended = 0;
});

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
  statementTimeoutMs: 1500,
  ...overrides,
});

type Parameters = Readonly<Record<string, string>>;
const parameters = (values: Parameters) => new Map(Object.entries(values));
const CRDB = {
  crdb_version: 'CockroachDB CCL v25.4.18 (aarch64-unknown-linux-gnu)',
  server_version: '13.0.0',
};
const FOR_REDSHIFT = 'For Amazon Redshift, choose the Amazon Redshift engine.';
const NOT_REDSHIFT = "This server isn't Amazon Redshift. Choose the PostgreSQL engine.";

describe('detectProfile', () => {
  it('moves a PostgreSQL connection to CockroachDB, and refuses Redshift', () => {
    expect(detectProfile(parameters(CRDB), 'postgres')).toBe('cockroachdb');
    expect(detectProfile(parameters({ server_version: '18.0' }), 'postgres')).toBe('postgres');
    expect(detectProfile(parameters({ server_version: '16.4 (Debian 16.4-1.pgdg120+1)' }), 'postgres')).toBe(
      'postgres',
    );
    expect(detectProfile(parameters({}), 'postgres')).toBe('postgres');
    expect(() => detectProfile(parameters({ server_version: '8.0.2' }), 'postgres')).toThrow(
      expect.objectContaining({ code: 'CONNECTION_REFUSED', hint: FOR_REDSHIFT }),
    );
  });

  it('keeps a Redshift connection on Redshift, and refuses any other server', () => {
    expect(detectProfile(parameters({ server_version: '8.0.2' }), 'redshift')).toBe('redshift');
    expect(detectProfile(parameters({}), 'redshift')).toBe('redshift');
    for (const values of [{ server_version: '16.4' }, CRDB])
      expect(() => detectProfile(parameters(values), 'redshift')).toThrow(
        expect.objectContaining({ code: 'CONNECTION_REFUSED', hint: NOT_REDSHIFT }),
      );
  });

  it('keeps a saved CockroachDB connection on CockroachDB', () => {
    for (const values of [{ server_version: '16.4' }, {}, CRDB] as Parameters[])
      expect(detectProfile(parameters(values), 'cockroachdb')).toBe('cockroachdb');
  });

  it('never moves a session to looser SQL rules: only PostgreSQL to CockroachDB, whose rules are postgres’s', () => {
    const engines: ProfileId[] = ['postgres', 'cockroachdb', 'redshift'];
    const sets: Parameters[] = [
      {},
      CRDB,
      { crdb_version: 'x' },
      ...['8.0.2', '9.6', '13.0.0', '18.0', 'x'].map((v) => ({ server_version: v })),
    ];
    for (const engine of engines)
      for (const values of sets) {
        let detected: ProfileId | null;
        try {
          detected = detectProfile(parameters(values), engine);
        } catch (error) {
          expect(error, `${engine} ${JSON.stringify(values)}`).toMatchObject({ code: 'CONNECTION_REFUSED' });
          continue;
        }
        expect([engine, ...(engine === 'postgres' ? ['cockroachdb'] : [])]).toContain(detected);
        if (!PROFILES.some((profile) => profile.id === engine)) continue;
        // The cockroachdb SQL rules are the postgres rules under their own id (sql-tools' dialects/cockroachdb.ts).
        const dialect = (id: ProfileId) => profileNamed(id, engine).dialect(null).sqlToolsDialect;
        expect([dialect(engine), ...(engine === 'postgres' ? ['cockroachdb'] : [])]).toContain(
          dialect(detected),
        );
      }
  });
});

describe('pgClientConfig with a profile', () => {
  const profile = (startup: PostgresProfile['startup']): PostgresProfile => ({ ...postgresProfile, startup });

  it('sends no options when the profile has none, and no statement_timeout when it sets it later', () => {
    const config = pgClientConfig(params(), {
      profile: profile(() => ({
        options: [],
        afterConnect: [{ name: 'statement_timeout', value: '1500' }],
        statementTimeoutAtStartup: false,
      })),
    });
    expect(config).not.toHaveProperty('options');
    expect(config).not.toHaveProperty('statement_timeout');
  });

  it('is Postgres’s without one', () => {
    expect(pgClientConfig(params())).toMatchObject({
      options: '-c DateStyle=ISO,MDY -c IntervalStyle=postgres -c bytea_output=hex',
      statement_timeout: 1500,
    });
  });
});

describe('applySettings', () => {
  it('sets each with set_config and bound values, never pasted into SQL', async () => {
    const queries: unknown[][] = [];
    const client = {
      query: (text: string, values: unknown[]) => (queries.push([text, values]), Promise.resolve()),
    };
    await applySettings(client as never, [
      { name: 'search_path', value: "app'; DROP TABLE t; --" },
      { name: 'timezone', value: 'UTC' },
    ]);
    expect(queries).toEqual([
      ['SELECT set_config($1, $2, false)', ['search_path', "app'; DROP TABLE t; --"]],
      ['SELECT set_config($1, $2, false)', ['timezone', 'UTC']],
    ]);
  });
});

describe('connectPostgres', () => {
  const connect = (engine?: ProfileId) => connectPostgres(params(), new AbortController().signal, engine);

  it('builds the session from the detected profile: CockroachDB’s for a PostgreSQL connection to CockroachDB', async () => {
    server.parameters = CRDB;
    const session = await connect();
    expect(session.profile).toBe(cockroachdbProfile);
    expect(session.server.flavor).toBe('cockroachdb');
    expect(server.queries.map((query) => query.text)).toEqual([cockroachdbProfile.factsSql]);
    expect(String(server.configs[0]?.options)).toContain('-c DateStyle=ISO,MDY');
  });

  it('keeps Postgres’s profile for a PostgreSQL server', async () => {
    server.parameters = { server_version: '18.0' };
    const session = await connect();
    expect(session.profile).toBe(postgresProfile);
    expect(session.server.flavor).toBeNull();
  });

  it('stops listening for ParameterStatus once connected', async () => {
    server.parameters = CRDB;
    await connect();
    expect(server.clients[0]?.connection.listenerCount('parameterStatus')).toBe(0);
  });

  it('hints at the Redshift engine when the startup packet’s settings are refused (review of #428, item 5)', async () => {
    server.connectError = Object.assign(new Error('unrecognized configuration parameter "intervalstyle"'), {
      code: '42704',
    });
    await expect(connect()).rejects.toMatchObject({ hint: FOR_REDSHIFT });
    const other = (await connect('cockroachdb').catch((error: unknown) => error)) as { hint?: string };
    expect(other).toMatchObject({ code: 'QUERY_ERROR' });
    expect(other.hint).toBeUndefined();
  });

  it('refuses a PostgreSQL connection to Redshift before running any query', async () => {
    server.parameters = { server_version: '8.0.2' };
    await expect(connect()).rejects.toMatchObject({ code: 'CONNECTION_REFUSED', hint: FOR_REDSHIFT });
    expect(server.queries).toEqual([]);
    expect(server.ended).toBe(1);
  });
});
