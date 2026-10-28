import { createFakeDialect, type DriverDescriptor, type FakeDriver } from '@suite/driver-api';
import { describe, expect, it } from 'vitest';

import { summarize } from '#core/runtime/safety';
import { windowA } from '../runtime/fakes';
import { setupQuery } from './setup';

// WP 5.6 (plan §2.1, review focus 3): the runner classifies with the dialect of the session's server, so a PostgreSQL
// connection that detection moved to CockroachDB is gated by CockroachDB's rules. The fake engine's own dialect is
// generic here, which reads a `[DELETE …]` statement source as a read, so only the session's dialect can ask.

const HIDDEN_DELETE = 'SELECT * FROM [DELETE FROM t RETURNING id]';

/** A Postgres-engine fake whose sessions report the CockroachDB flavor, with a dialect that follows the flavor. */
const cockroachSessions = (fake: FakeDriver): DriverDescriptor => ({
  ...fake.descriptor,
  createDialect: (server) => ({
    ...createFakeDialect('postgres'),
    sqlToolsDialect: server?.flavor === 'cockroachdb' ? 'cockroachdb' : 'generic',
  }),
  async connect(params, signal) {
    const session = await fake.descriptor.connect(params, signal);
    Object.defineProperty(session, 'server', { value: { ...session.server, flavor: 'cockroachdb' } });
    return session;
  },
});

describe("the runner and the session's dialect", () => {
  it('asks before a DELETE inside a statement source on a session detected as CockroachDB', async () => {
    expect(summarize(HIDDEN_DELETE, 'generic')[0]?.classification.kind).toBe('read');
    const { runner } = await setupQuery({
      config: { engine: 'postgres', safeMode: 'confirmDestructive' },
      fake: { engine: 'postgres' },
      descriptor: cockroachSessions,
    });
    const answer = await runner.run(
      { connectionId: 'conn-1', sessionKey: 'tab:t1', sql: HIDDEN_DELETE, sqlOffset: 0 },
      windowA,
    );
    expect(answer).toMatchObject({
      status: 'needsConfirmation',
      statements: [{ classification: { kind: 'write', destructive: true } }],
    });
  });
});
