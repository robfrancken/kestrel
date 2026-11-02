import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { CellKindSchema, CellValueSchema } from '@suite/contracts';
import type {
  ConnectParams,
  ConformanceFixture,
  DriverDescriptor,
  DriverSession,
  TestEnv,
} from '@suite/driver-api';
import {
  CONFORMANCE_CASES,
  CONFORMANCE_GROUPS,
  type ConformanceOptions,
} from '@suite/driver-api/conformance';
import { splitStatements } from '@suite/sql-tools';
import { testDatabaseName } from '@suite/test-env';
import { z } from 'zod';

// suite-driver.conformance.json (WP 5.1 PR 7, plan §3.8): how to run the driver conformance suite against an external
// driver, as data, since the driver isn't TypeScript. Templates fill in what only the run knows:
// - in params, {env.host}, {env.port}, {env.user}, {env.password}, {tempDir} and {database} (not in adminParams);
// - in SQL, {name} through the profile's quoteIdentifier, {seconds} as a number and {zone} through its literal.
// A password never sits in the file: only {env.password} fills one, from SUITE_DRIVER_PASSWORD.

export const CONFORMANCE_FILE = 'suite-driver.conformance.json';

const TEMPLATE = /\{([A-Za-z][\w.]*)\}/g;
const PASSWORD = '{env.password}';
const PARAM_KEYS = ['{env.host}', '{env.port}', '{env.user}', PASSWORD, '{tempDir}', '{database}'];

/** A string whose templates are all in `allowed`. */
const templated = (allowed: readonly string[]) =>
  z.string().superRefine((text, ctx) => {
    for (const [found] of text.matchAll(TEMPLATE))
      if (!allowed.includes(found))
        ctx.addIssue({
          code: 'custom',
          message: `${found} isn’t a template here (${allowed.join(', ') || 'none'})`,
        });
  });

/** Connection params: each value a template string; a password only as {env.password}. */
const paramsSchema = (allowed: readonly string[]) =>
  z
    .strictObject({
      host: templated(allowed),
      port: templated(allowed),
      socketPath: templated(allowed),
      user: templated(allowed),
      password: templated(allowed),
      database: templated(allowed),
      file: templated(allowed),
      options: z.record(z.string(), templated(allowed)),
    })
    .partial()
    .superRefine((params, ctx) => {
      for (const [key, value] of Object.entries(params)) {
        const values = typeof value === 'string' ? [value] : Object.values(value ?? {});
        for (const text of values)
          if (key === 'password' ? text !== PASSWORD : text.includes(PASSWORD))
            ctx.addIssue({
              code: 'custom',
              path: [key],
              message: `A password never goes in the file: give "password": "${PASSWORD}" and set SUITE_DRIVER_PASSWORD`,
            });
      }
    });

const keysOf = <K extends string>(keys: readonly K[]) => z.enum(keys as unknown as [K, ...K[]]);

export const ConformanceFileSchema = z.strictObject({
  /** The engine to run, when the driver serves more than one (`--engine` picks another). */
  engine: z.string().min(1).optional(),
  env: z.strictObject({ label: z.string().min(1).max(100), tempDir: z.boolean().optional() }),
  params: paramsSchema(PARAM_KEYS),
  adminParams: paramsSchema(PARAM_KEYS.filter((key) => key !== '{database}')),
  createDatabaseSql: templated(['{name}']).optional(),
  dropDatabaseSql: templated(['{name}']).optional(),
  setupSql: z.array(z.string()),
  sleepSql: templated(['{seconds}']),
  setTimeZoneSql: templated(['{zone}']).optional(),
  typeSamples: z.array(
    z.strictObject({
      column: z.string().min(1),
      insertSql: z.string(),
      expected: CellValueSchema,
      kind: CellKindSchema,
    }),
  ),
  bigTableRows: z.int().min(100_000),
  /** ConformanceOptions without env, databaseName and splitStatements, which the runner sets. */
  options: z
    .strictObject({
      skip: z.partialRecord(keysOf(CONFORMANCE_GROUPS), z.string().min(1)),
      skipCases: z.partialRecord(keysOf(CONFORMANCE_CASES), z.string().min(1)),
      notice: z.strictObject({ sql: z.string(), message: z.string() }),
      introspectionStatements: z.boolean(),
      bulkTables: z.boolean(),
      socketFactory: z.boolean(),
      fetch: z.boolean(),
      timeoutMs: z.int().positive(),
    })
    .partial()
    .optional(),
});

export type ConformanceFile = z.input<typeof ConformanceFileSchema>;

/** What the run was given: the flags, and the password from SUITE_DRIVER_PASSWORD. */
export interface RunInputs {
  host: string | null;
  port: string | null;
  user: string | null;
  password: string | null;
}

export interface PreparedConformance {
  fixture: ConformanceFixture;
  options: ConformanceOptions;
  /** Removes the run's temp folder. */
  dispose(): void;
}

/** `text` with each `{key}` of `values` replaced; one whole template becomes its value, null included. */
function fill(text: string, values: Record<string, string | null>): string | null {
  const whole = /^\{([A-Za-z][\w.]*)\}$/.exec(text);
  if (whole) return values[text] ?? null;
  return text.replace(TEMPLATE, (found) => values[found] ?? '');
}

/** The suite's fixture and options for `file`, run against `descriptor`. */
export function prepareConformance(
  input: ConformanceFile,
  descriptor: DriverDescriptor,
  inputs: RunInputs,
): PreparedConformance {
  const file = ConformanceFileSchema.parse(input);
  const dialect = descriptor.createDialect(null);
  const tempDir = file.env.tempDir ? mkdtempSync(path.join(tmpdir(), 'suite-conformance-')) : null;
  const env: TestEnv = {
    label: file.env.label,
    host: inputs.host,
    port: inputs.port === null ? null : Number(inputs.port),
    user: inputs.user,
    password: inputs.password,
    tempDir,
  };
  const params = (
    template: z.output<typeof ConformanceFileSchema>['params'],
    database: string | null,
  ): ConnectParams => {
    const values = {
      '{env.host}': env.host,
      '{env.port}': env.port === null ? null : String(env.port),
      '{env.user}': env.user,
      [PASSWORD]: env.password,
      '{tempDir}': env.tempDir,
      '{database}': database,
    };
    const value = (key: Exclude<keyof typeof template, 'options'>): string | null =>
      template[key] === undefined ? null : fill(template[key], values);
    const port = value('port');
    return {
      host: value('host'),
      port: port === null || port === '' ? null : Number(port),
      socketPath: value('socketPath'),
      user: value('user'),
      password: value('password'),
      database: value('database'),
      file: value('file'),
      ssl: { mode: 'disable', ca: null, cert: null, key: null, servername: null },
      options: Object.fromEntries(
        Object.entries(template.options ?? {}).map(([key, text]) => [key, fill(text, values) ?? '']),
      ),
      readOnly: false,
      applicationName: 'suite-conformance',
      connectTimeoutMs: 10_000,
      statementTimeoutMs: null,
    };
  };
  const named = (sql: string | undefined) => async (admin: DriverSession, name: string) => {
    if (sql === undefined) return;
    await admin.execute(sql.replaceAll('{name}', dialect.quoteIdentifier(name)), {
      signal: new AbortController().signal,
      batchSize: 1,
      onColumns: () => undefined,
      onRows: () => Promise.resolve(),
    });
  };
  const { setTimeZoneSql } = file;
  const fixture: ConformanceFixture = {
    engine: descriptor.info.engine,
    descriptor,
    adminParams: () => params(file.adminParams, null),
    paramsFor: (_env, database) => params(file.params, database),
    createDatabase: named(file.createDatabaseSql),
    dropDatabase: named(file.dropDatabaseSql),
    setupSql: file.setupSql,
    sleepSql: (seconds) => file.sleepSql.replaceAll('{seconds}', String(Number(seconds))),
    typeSamples: file.typeSamples,
    bigTableRows: file.bigTableRows,
  };
  const options: ConformanceOptions = {
    ...file.options,
    env,
    databaseName: testDatabaseName('conformance'),
    splitStatements: (sql) => splitStatements(sql, dialect.sqlToolsDialect).map((range) => range.text),
    ...(setTimeZoneSql === undefined
      ? {}
      : { setTimeZoneSql: (zone: string) => setTimeZoneSql.replaceAll('{zone}', dialect.literal(zone)) }),
  };
  return {
    fixture,
    options,
    dispose: () => {
      if (tempDir) rmSync(tempDir, { recursive: true, force: true });
    },
  };
}
