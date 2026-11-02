import { describe, expect, it } from 'vitest';

import { readOnlyStatements } from '#core/runtime/session-read-only';

// Read-only for open sessions (spec 01 §4.5 item 6). WP 5.6 (§2.11): CockroachDB takes Postgres's statement; Redshift's
// enforcement of it is unverified, so it has none, and callers fail closed (a level change reconnects, smoke checks give
// readOnlyUnavailable, MCP refuses reads unless the connection is at readOnly).

describe('readOnlyStatements', () => {
  it("gives CockroachDB Postgres's statements", () => {
    for (const on of [true, false])
      expect(readOnlyStatements('cockroachdb')?.(on, false)).toEqual(
        readOnlyStatements('postgres')?.(on, false),
      );
    expect(readOnlyStatements('cockroachdb')?.(true, false)).toEqual([
      'SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY',
    ]);
  });

  it('gives Redshift none', () => {
    expect(readOnlyStatements('redshift')).toBeNull();
  });

  // WP 5.3 plan §2.18: SQL Server has no statement that makes a session read-only; the driver's rollback wrap is its
  // own, so smoke checks give readOnlyUnavailable and MCP reads it only at readOnly.
  it('gives SQL Server none', () => {
    expect(readOnlyStatements('sqlserver')).toBeNull();
  });

  // WP 5.5 PR 2 (plan §2.11, approval change 6): the driver keeps `readonly = 2` itself and never sends it, so a user
  // whose profile sets it isn't refused. Leaving read-only reconnects, which is cheap over stateless HTTP: the driver
  // would refuse `SET readonly = 0`.
  it('gives ClickHouse SET readonly = 2 to turn read-only on, and a reconnect to turn it off', () => {
    expect(readOnlyStatements('clickhouse')?.(true, false)).toEqual(['SET readonly = 2']);
    expect(readOnlyStatements('clickhouse')?.(true, true)).toEqual(['SET readonly = 2']);
    expect(readOnlyStatements('clickhouse')?.(false, false)).toBeNull();
    expect(readOnlyStatements('clickhouse')?.(false, true)).toBeNull();
  });
});
