import { existsSync } from 'node:fs';

import { createFakeDriver } from '@suite/driver-api';
import type { DriverSession } from '@suite/driver-api';
import { describe, expect, it } from 'vitest';

import { ConformanceFileSchema, prepareConformance, type ConformanceFile } from './fixture';

// suite-driver.conformance.json (WP 5.1 PR 7, plan §3.8): what an external driver's folder says about running the
// conformance suite against it, and how the runner turns it into the suite's fixture and options.

const FILE = {
  engine: 'fake',
  env: { label: 'fake', tempDir: true },
  params: {
    host: '{env.host}',
    port: '{env.port}',
    user: '{env.user}',
    password: '{env.password}',
    file: '{tempDir}',
    database: '{database}',
  },
  adminParams: { file: '{tempDir}' },
  createDatabaseSql: 'CREATE DATABASE {name}',
  dropDatabaseSql: 'DROP DATABASE {name}',
  setupSql: ['CREATE TABLE t (a int)', "INSERT INTO t VALUES ('{not a template}')"],
  sleepSql: 'SELECT fake_sleep({seconds})',
  setTimeZoneSql: 'SET TIME ZONE {zone}',
  typeSamples: [
    {
      column: 'c_int',
      insertSql: 'INSERT INTO suite_types (c_int) VALUES (42)',
      expected: 42,
      kind: 'number',
    },
  ],
  bigTableRows: 100_000,
  options: { introspectionStatements: true, skip: { transactions: 'no transactions', fetch: 'no fetch' } },
} satisfies ConformanceFile;

const parse = (patch: Record<string, unknown>) => ConformanceFileSchema.safeParse({ ...FILE, ...patch });
const messages = (patch: Record<string, unknown>): string =>
  JSON.stringify(parse(patch).error?.issues.map((issue) => issue.message) ?? []);

describe('ConformanceFileSchema', () => {
  it('accepts a complete file', () => {
    expect(parse({}).success).toBe(true);
  });

  it('rejects a template key the field doesn’t know', () => {
    expect(messages({ params: { host: '{env.hostname}' } })).toMatch(/\{env\.hostname\}/);
    expect(messages({ adminParams: { database: '{database}' } })).toMatch(/\{database\}/);
    expect(messages({ sleepSql: 'SELECT fake_sleep({secs})' })).toMatch(/\{secs\}/);
    expect(messages({ createDatabaseSql: 'CREATE DATABASE {database}' })).toMatch(/\{database\}/);
    expect(messages({ setTimeZoneSql: "SET TIME ZONE '{zone}' -- {name}" })).toMatch(/\{name\}/);
  });

  it('rejects a password in the file: only {env.password}, from SUITE_DRIVER_PASSWORD, may fill one', () => {
    expect(messages({ params: { password: 'hunter2' } })).toMatch(/SUITE_DRIVER_PASSWORD/);
    expect(messages({ params: { user: '{env.password}' } })).toMatch(/SUITE_DRIVER_PASSWORD/);
    expect(parse({ env: { label: 'x', password: 'hunter2' } }).success).toBe(false);
    expect(messages({ params: { password: 'hunter2' } })).not.toContain('hunter2');
  });

  it('rejects unknown fields, a group or case the suite doesn’t have, and too small a big table', () => {
    expect(parse({ extra: true }).success).toBe(false);
    expect(parse({ params: { ssl: 'on' } }).success).toBe(false);
    expect(parse({ options: { skip: { nosuch: 'x' } } }).success).toBe(false);
    expect(parse({ options: { skipCases: { 'nosuch.case': 'x' } } }).success).toBe(false);
    expect(parse({ options: { splitStatements: true } }).success).toBe(false);
    expect(parse({ bigTableRows: 10 }).success).toBe(false);
  });
});

describe('prepareConformance', () => {
  const fake = createFakeDriver();
  const dialect = fake.descriptor.createDialect(null);
  const inputs = { host: 'db.test', port: '5433', user: 'tester', password: 'from-env' };

  it('fills the params from the run’s inputs, a fresh temp folder and the database', () => {
    const one = prepareConformance(FILE, fake.descriptor, inputs);
    const two = prepareConformance(FILE, fake.descriptor, inputs);
    try {
      const env = one.options.env;
      expect(env).toMatchObject({
        label: 'fake',
        host: 'db.test',
        port: 5433,
        user: 'tester',
        password: 'from-env',
      });
      expect(env.tempDir && existsSync(env.tempDir)).toBe(true);
      expect(two.options.env.tempDir).not.toBe(env.tempDir);
      expect(one.fixture.paramsFor(env, 'suite_db')).toMatchObject({
        host: 'db.test',
        port: 5433,
        user: 'tester',
        password: 'from-env',
        file: env.tempDir,
        database: 'suite_db',
      });
      expect(one.fixture.adminParams(env)).toMatchObject({
        host: null,
        port: null,
        password: null,
        file: env.tempDir,
      });
    } finally {
      one.dispose();
      two.dispose();
    }
    expect(existsSync(one.options.env.tempDir ?? '')).toBe(false);
  });

  it('leaves a param the run didn’t give null', () => {
    const run = prepareConformance(FILE, fake.descriptor, {
      host: null,
      port: null,
      user: null,
      password: null,
    });
    try {
      expect(run.fixture.paramsFor(run.options.env, 'db')).toMatchObject({
        host: null,
        port: null,
        user: null,
        password: null,
      });
    } finally {
      run.dispose();
    }
  });

  it('quotes {name} with the profile, writes {zone} as a literal and {seconds} as a number', async () => {
    const run = prepareConformance(FILE, fake.descriptor, inputs);
    try {
      const sent: string[] = [];
      const admin = {
        execute: (sql: string) => (sent.push(sql), Promise.resolve({})),
      } as unknown as DriverSession;
      await run.fixture.createDatabase(admin, 'odd "name"');
      await run.fixture.dropDatabase(admin, 'odd "name"');
      expect(sent).toEqual([
        `CREATE DATABASE ${dialect.quoteIdentifier('odd "name"')}`,
        `DROP DATABASE ${dialect.quoteIdentifier('odd "name"')}`,
      ]);
      expect(run.options.setTimeZoneSql?.("Europe/Paris'")).toBe(
        `SET TIME ZONE ${dialect.literal("Europe/Paris'")}`,
      );
      expect(run.fixture.sleepSql(2)).toBe('SELECT fake_sleep(2)');
      expect(run.fixture.setupSql).toEqual(FILE.setupSql);
    } finally {
      run.dispose();
    }
  });

  it('passes options.skip and the rest of the options to the suite, and splits with the profile’s dialect', () => {
    const run = prepareConformance(FILE, fake.descriptor, inputs);
    try {
      expect(run.options.skip).toEqual(FILE.options.skip);
      expect(run.options.introspectionStatements).toBe(true);
      expect(run.options.databaseName).toMatch(/conformance/);
      expect(run.options.splitStatements('SELECT 1; SELECT 2;')).toEqual(['SELECT 1', 'SELECT 2']);
      // A trailing line comment stays with its statement, semicolons and all (the fake's op trailer).
      const trailed = 'CREATE TABLE t (a int)\n-- fake:{"op":";"}';
      expect(run.options.splitStatements(trailed)).toEqual([trailed]);
      expect(run.fixture.engine).toBe('fake');
      expect(run.fixture.descriptor).toBe(fake.descriptor);
    } finally {
      run.dispose();
    }
  });
});
