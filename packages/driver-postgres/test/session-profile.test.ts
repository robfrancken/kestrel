import { EventEmitter } from 'node:events';
import net from 'node:net';

import { suiteError } from '@suite/contracts';
import type pg from 'pg';
import { describe, expect, it, vi } from 'vitest';

import { postgresProfile } from '../src/profiles/postgres';
import type { PostgresProfile } from '../src/profiles/types';
import { PostgresSession } from '../src/session';
import { builtinType } from '../src/types';

// A session built from its profile (WP 5.6 plan §2.1): the facts query, how catalog rows come back, result-column
// types and errors are the profile's.

const FACTS = { pid: '77', version: '8.0.2', database: 'dev', standard_strings: 'off' };

/** A pg.Client that answers every query with `answer(text)`, and records what it was asked. */
function fakeClient(answer: (text: string) => unknown[]) {
  const queries: { text: string; values: unknown }[] = [];
  const client = Object.assign(new EventEmitter(), {
    connection: new EventEmitter(),
    query: (text: string, values?: unknown) => {
      queries.push({ text, values });
      return Promise.resolve({ rows: answer(text) });
    },
    end: () => Promise.resolve(),
  });
  return { client: client as unknown as pg.Client, queries };
}

const FACTS_SQL = 'SELECT 77 AS pid';

/** A profile that differs from Postgres's where the session asks it. */
const profile = (overrides: Partial<PostgresProfile>): PostgresProfile => ({
  ...postgresProfile,
  id: 'redshift',
  factsSql: FACTS_SQL,
  serverInfo: (facts) => ({
    version: `Redshift ${facts.version}`,
    versionNumber: null,
    flavor: 'redshift',
    standardStrings: false,
  }),
  ...overrides,
});

describe('PostgresSession from a profile', () => {
  it('reads the profile’s facts: the server, the backend and the database', async () => {
    const { client, queries } = fakeClient(() => [FACTS]);
    const session = await PostgresSession.start(client, profile({}));
    expect(queries.map((query) => query.text)).toEqual([FACTS_SQL]);
    expect(session.server).toMatchObject({ version: 'Redshift 8.0.2', flavor: 'redshift' });
    expect(session.backendId).toBe('77');
    expect(session.catalog).toMatchObject({ database: 'dev', standardStrings: false });
    expect(await session.currentDatabase()).toBe('dev');
  });

  it('refuses facts without a backend or a database', async () => {
    const { client } = fakeClient(() => [{ version: '8.0.2' }]);
    await expect(PostgresSession.start(client, profile({}))).rejects.toMatchObject({ code: 'INTERNAL' });
  });

  it('wraps catalog queries in json_agg for json rows, and sends them as written for plain rows', async () => {
    const rows = [{ name: 'public' }];
    const json = fakeClient((text) => (text === FACTS_SQL ? [FACTS] : [{ rows: JSON.stringify(rows) }]));
    const jsonSession = await PostgresSession.start(json.client, profile({ catalogRows: 'json' }));
    expect(await jsonSession.catalog.rows('SELECT nspname AS name FROM pg_namespace')).toEqual(rows);
    expect(json.queries[1]?.text).toMatch(
      /^SELECT coalesce\(json_agg\(q\), '\[\]'::json\)::text AS rows FROM \(/,
    );

    const plain = fakeClient((text) => (text === FACTS_SQL ? [FACTS] : rows));
    const plainSession = await PostgresSession.start(plain.client, profile({ catalogRows: 'plain' }));
    expect(await plainSession.catalog.rows('SELECT nspname AS name FROM pg_namespace', [1])).toEqual(rows);
    expect(plain.queries[1]).toEqual({ text: 'SELECT nspname AS name FROM pg_namespace', values: [1] });
  });

  it('maps catalog errors with the profile’s mapError', async () => {
    const mapError = vi.fn(() => suiteError('QUERY_ERROR', 'mapped by the profile'));
    const { client } = fakeClient((text) => {
      if (text === FACTS_SQL) return [FACTS];
      throw new Error('raw');
    });
    const session = await PostgresSession.start(client, profile({ catalogRows: 'plain', mapError }));
    await expect(session.catalog.rows('SELECT 1')).rejects.toMatchObject({
      message: 'mapped by the profile',
    });
    expect(mapError).toHaveBeenCalledWith(expect.objectContaining({ message: 'raw' }), 'SELECT 1');
  });

  it('takes its introspector and result-column types from the profile', async () => {
    const introspector = { databases: () => Promise.resolve(['dev']) };
    const columnTypes = vi.fn(() => ({ describe: vi.fn(), typeOf: (oid: number) => builtinType(oid)! }));
    const { client } = fakeClient(() => [FACTS]);
    const session = await PostgresSession.start(
      client,
      profile({ introspector: () => introspector as never, columnTypes }),
    );
    expect(session.introspector).toBe(introspector);
    expect(columnTypes).toHaveBeenCalledTimes(1);
    expect(session.profile.factsSql).toBe(FACTS_SQL);
  });

  it('cancelByProtocol sends the CancelRequest through the session’s socket factory', async () => {
    const { client } = fakeClient(() => [FACTS]);
    Object.assign(client, { host: 'db.example.com', port: 5439, processID: 77, secretKey: 9 });
    const socketFactory = vi.fn(() => {
      const socket = new net.Socket();
      socket.connect = () => socket.destroy(suiteError('EGRESS_DENIED', 'blocked'));
      return socket;
    });
    const session = await PostgresSession.start(client, profile({}), socketFactory);
    await expect(session.cancelByProtocol()).resolves.toBeUndefined();
    expect(socketFactory).toHaveBeenCalledTimes(1);
  });
});
