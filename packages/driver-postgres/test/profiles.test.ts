import type { ConnectParams, DriverSession, ServerInfo } from '@suite/driver-api';
import { describe, expect, it, vi } from 'vitest';

import { descriptorFor, postgresDescriptor } from '../src/descriptor';
import { profileOf, profilesFor } from '../src/profiles';
import { postgresProfile } from '../src/profiles/postgres';
import type { PostgresProfile } from '../src/profiles/types';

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

  it('gives the profile the server’s flavor names, and the fallback’s without a flavor', () => {
    expect(profileOf({ version: '18.0', versionNumber: 180000, flavor: null }, 'postgres')).toBe(
      postgresProfile,
    );
  });

  it('refuses a flavor outside the profiles it has, rather than lending it the fallback’s (review of #445)', () => {
    const redshift = { version: 'Redshift 1.0.85742', versionNumber: 85742, flavor: 'redshift' };
    // Redshift's profile is registered (PR 5), but detection never gives a PostgreSQL session it.
    expect(() => profileOf(redshift, 'postgres', profilesFor('postgres'))).toThrow(/No redshift profile/);
    expect(() => profileOf({ ...redshift, flavor: 'cockroachdb' }, 'postgres', [postgresProfile])).toThrow(
      /No cockroachdb profile/,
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

describe('descriptorFor', () => {
  it('is Postgres’s descriptor over Postgres’s profile alone, with the profile’s own methods', () => {
    expect(descriptorFor('postgres', [postgresProfile])).toMatchObject({
      info: postgresProfile.info,
      createDialect: postgresProfile.dialect,
      cancel: postgresProfile.cancel,
      capabilitiesFor: postgresProfile.capabilitiesFor,
      ...postgresProfile.admin,
    });
    expect(postgresDescriptor.info).toBe(postgresProfile.info);
  });

  it('refuses an engine without a registered profile, rather than lending it Postgres’s', () => {
    expect(() => descriptorFor('redshift', [postgresProfile])).toThrow(/No redshift profile/);
  });

  // A second profile, as PR 4 adds CockroachDB's, makes the methods that differ dispatch.
  describe('with a second profile', () => {
    const SECOND = 'cockroachdb';
    const locks = vi.fn(() => Promise.resolve([]));
    const other: PostgresProfile = {
      ...postgresProfile,
      id: SECOND,
      info: { ...postgresProfile.info, engine: SECOND, displayName: 'CockroachDB' },
      capabilitiesFor: () => ({ ...postgresProfile.info.capabilities, features: [] }),
      dialect: (server) => ({ ...postgresProfile.dialect(server), engine: SECOND }),
      admin: { ...postgresProfile.admin, locks, processList: undefined },
    };
    const profiles = [postgresProfile, other];
    const at = (flavor: string | null): ServerInfo => ({ version: '', versionNumber: null, flavor });
    const session = (flavor: string | null) => ({ server: at(flavor) }) as DriverSession;

    it('dispatches what differs on the server’s flavor, and keeps what every profile shares', () => {
      const descriptor = descriptorFor('postgres', profiles);
      expect(descriptor.info).toBe(postgresProfile.info);
      expect(descriptor.createDialect(at(null)).engine).toBe('postgres');
      expect(descriptor.createDialect(at(SECOND)).engine).toBe(SECOND);
      expect(descriptor.capabilitiesFor(at(SECOND)).features).toEqual([]);
      expect(descriptor).toHaveProperty('cancel', postgresProfile.cancel);
      expect(descriptor).toHaveProperty('explainPlan', postgresProfile.admin.explainPlan);
    });

    it('declares a method any profile has, and refuses it for a session whose profile lacks it', async () => {
      const descriptor = descriptorFor('postgres', profiles);
      await descriptor.locks?.(session(SECOND));
      expect(locks).toHaveBeenCalledTimes(1);
      expect(descriptor).toHaveProperty('processList', expect.any(Function));
      await expect(descriptor.processList?.(session(SECOND))).rejects.toMatchObject({ code: 'UNSUPPORTED' });
    });

    it('uses the engine’s own profile without a server', () => {
      expect(descriptorFor(SECOND, profiles).createDialect(null).engine).toBe(SECOND);
      expect(descriptorFor(SECOND, profiles).info.displayName).toBe('CockroachDB');
    });
  });
});
