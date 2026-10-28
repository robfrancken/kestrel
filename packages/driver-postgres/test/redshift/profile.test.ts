import { DriverInfoSchema, suiteError } from '@suite/contracts';
import type { ConnectParams, DriverSession } from '@suite/driver-api';
import { describe, expect, it, vi } from 'vitest';

import { descriptorFor, redshiftDescriptor } from '#driver-postgres/descriptor';
import { PROFILES, profilesFor } from '#driver-postgres/profiles';
import { detectProfile, redshiftStartupHint } from '#driver-postgres/profiles/detect';
import { postgresProfile } from '#driver-postgres/profiles/postgres';
import { redshiftProfile } from '#driver-postgres/profiles/redshift';
import { parsePostgresUrl } from '#driver-postgres/url';

// Amazon Redshift's profile (WP 5.6 plan §2.3, Task 5.1): its connection form, startup settings sent with set_config,
// facts, capabilities and cancel. Labelled a preview until PR 7 checks it against a live cluster.

const params = (overrides: Partial<ConnectParams> = {}): ConnectParams => ({
  host: 'example.redshift.amazonaws.com',
  port: 5439,
  socketPath: null,
  user: 'ada',
  password: 'pw',
  database: 'dev',
  file: null,
  ssl: { mode: 'verify-full', ca: null, cert: null, key: null, servername: null },
  options: {},
  readOnly: false,
  applicationName: 'TestApp',
  connectTimeoutMs: 5000,
  statementTimeoutMs: null,
  ...overrides,
});

const VERSION =
  'PostgreSQL 8.0.2 on i686-pc-linux-gnu, compiled by GCC gcc (GCC) 3.4.2 20041017 (Red Hat 3.4.2-6.fc3), ' +
  'Redshift 1.0.85742';

describe('redshiftDescriptor', () => {
  it('has an Amazon Redshift connection form on port 5439 and the redshift URL scheme', () => {
    const { info } = redshiftDescriptor;
    expect(DriverInfoSchema.parse(info)).toEqual(info);
    expect(info).toMatchObject({
      engine: 'redshift',
      displayName: 'Amazon Redshift',
      icon: 'redshift',
      defaultPort: 5439,
      urlSchemes: ['redshift'],
      fileExtensions: [],
    });
    expect(info.fields.find((field) => field.key === 'port')?.defaultValue).toBe(5439);
    expect(info.fields.find((field) => field.key === 'database')?.placeholder).toBe('dev');
  });

  it('declares what Redshift can do: no RETURNING, savepoints, indexes or analysed plans', () => {
    const capabilities = redshiftDescriptor.capabilitiesFor({
      version: 'Redshift 1.0.85742',
      versionNumber: 85742,
      flavor: 'redshift',
    });
    expect(capabilities).toEqual(redshiftDescriptor.info.capabilities);
    expect(capabilities).toMatchObject({
      returning: 'none',
      savepoints: false,
      transactionalDdl: false,
      backup: null,
      features: ['explainPlan'],
      objectKinds: ['database', 'schema', 'table', 'view', 'materializedView', 'function', 'procedure'],
    });
    expect(capabilities).not.toHaveProperty('security');
  });

  it('declares only explainPlan of the admin methods', () => {
    expect(typeof redshiftDescriptor.explainPlan).toBe('function');
    for (const method of ['processList', 'locks', 'serverStatus', 'serverVariables', 'principals'] as const)
      expect(redshiftDescriptor, method).not.toHaveProperty(method);
  });

  it('parses redshift:// URLs as Redshift connections on port 5439, verified with TLS unless the URL says otherwise', () => {
    expect(parsePostgresUrl('redshift://u@h/dev').draft).toMatchObject({
      engine: 'redshift',
      port: 5439,
      ssl: { mode: 'verify-full' },
    });
    expect(parsePostgresUrl('redshift://u@h:5440/dev?sslmode=require').draft).toMatchObject({
      port: 5440,
      ssl: { mode: 'require' },
    });
    expect(parsePostgresUrl('postgresql://u@h/dev').draft).not.toHaveProperty('ssl');
  });

  it('is served by its own profile alone', () => {
    expect(profilesFor('redshift')).toEqual([redshiftProfile]);
    expect(descriptorFor('redshift')).toMatchObject({
      createDialect: redshiftProfile.dialect,
      cancel: redshiftProfile.cancel,
      capabilitiesFor: redshiftProfile.capabilitiesFor,
    });
    expect(PROFILES).toContain(redshiftProfile);
  });
});

describe('redshiftProfile', () => {
  it('sends nothing in the startup packet and every setting afterwards with set_config', () => {
    expect(
      redshiftProfile.startup(
        params({
          options: { search_path: 'a, "b c"', timezone: 'UTC' },
          statementTimeoutMs: 5000,
          readOnly: true,
        }),
      ),
    ).toEqual({
      options: [],
      statementTimeoutAtStartup: false,
      afterConnect: [
        { name: 'datestyle', value: 'ISO, MDY' },
        { name: 'extra_float_digits', value: '2' },
        { name: 'search_path', value: 'a, "b c"' },
        { name: 'timezone', value: 'UTC' },
        { name: 'statement_timeout', value: '5000' },
      ],
    });
    expect(redshiftProfile.startup(params()).afterConnect).toEqual([
      { name: 'datestyle', value: 'ISO, MDY' },
      { name: 'extra_float_digits', value: '2' },
    ]);
  });

  it('asks only for what Redshift has: no server_version_num, no two-argument current_setting', () => {
    expect(redshiftProfile.factsSql).toBe(
      'SELECT pg_backend_pid()::text AS pid, version() AS version, current_database() AS database',
    );
    expect(redshiftProfile.catalogRows).toBe('plain');
  });

  it('reads its version from version(), and strings as non-standard (Q8)', () => {
    expect(redshiftProfile.serverInfo({ pid: '1', version: VERSION, database: 'dev' })).toEqual({
      version: 'Redshift 1.0.85742',
      versionNumber: 85742,
      flavor: 'redshift',
      standardStrings: false,
      scramIterations: null,
    });
    expect(
      redshiftProfile.serverInfo({ pid: '1', version: 'PostgreSQL 8.0.2', database: 'dev' }),
    ).toMatchObject({
      version: 'Redshift',
      versionNumber: null,
    });
  });

  it('has its own dialect and SQL rules', () => {
    expect(redshiftProfile.dialect(null)).toMatchObject({ engine: 'redshift', sqlToolsDialect: 'redshift' });
  });

  it('cancels with pg_cancel_backend on an extra session, as Postgres does', () => {
    expect(redshiftProfile.cancel).toBe(postgresProfile.cancel);
  });

  it('is refused by detection when the server isn’t Redshift, and the reverse', () => {
    expect(detectProfile(new Map([['server_version', '8.0.2']]), 'redshift')).toBe('redshift');
    expect(() => detectProfile(new Map([['server_version', '16.4']]), 'redshift')).toThrow(
      expect.objectContaining({ code: 'CONNECTION_REFUSED' }),
    );
    expect(() => detectProfile(new Map([['server_version', '8.0.2']]), 'postgres')).toThrow(
      expect.objectContaining({ hint: 'For Amazon Redshift, choose the Amazon Redshift engine.' }),
    );
  });
});

// The review of #428, item 5 (plan §2.1): a PostgreSQL connection to Redshift may fail at the startup packet itself,
// over a setting Redshift doesn't take, before detection can say which engine it reached.
describe('redshiftStartupHint', () => {
  const startup = postgresProfile.startup(params({ options: { search_path: 'app' } }));
  const failed = (message: string) => suiteError('QUERY_ERROR', message, { engineCode: '42704' });

  it('adds the Redshift hint to an error that names a startup setting', () => {
    for (const message of [
      'unrecognized configuration parameter "intervalstyle"',
      'unrecognized configuration parameter "bytea_output"',
      'invalid value for parameter "DateStyle"',
      'unsupported startup parameter: options',
      'unrecognized configuration parameter "statement_timeout"',
    ])
      expect(redshiftStartupHint(failed(message), startup), message).toMatchObject({
        code: 'QUERY_ERROR',
        message,
        hint: 'For Amazon Redshift, choose the Amazon Redshift engine.',
      });
  });

  it('leaves any other error as it was', () => {
    const auth = suiteError('AUTH_FAILED', 'password authentication failed for user "ada"');
    expect(redshiftStartupHint(auth, startup)).toBe(auth);
    const hinted = suiteError('QUERY_ERROR', 'unrecognized configuration parameter "intervalstyle"', {
      hint: 'theirs',
    });
    expect(redshiftStartupHint(hinted, startup)).toBe(hinted);
  });
});

describe('a Redshift session', () => {
  it('lets the gate decide alone: read-only sends nothing to the server', () => {
    // No session layer (§2.3): the core's readOnlyStatements('redshift') is null, and connecting sets nothing either.
    expect(redshiftProfile.startup(params({ readOnly: true })).afterConnect.map((s) => s.name)).not.toContain(
      'default_transaction_read_only',
    );
  });

  it('sends EXPLAIN without ANALYZE only', async () => {
    const execute = vi.fn();
    const session = { execute } as unknown as DriverSession;
    await expect(
      redshiftDescriptor.explainPlan?.(session, 'SELECT 1', {
        analyze: true,
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({ code: 'UNSUPPORTED' });
    expect(execute).not.toHaveBeenCalled();
  });
});
