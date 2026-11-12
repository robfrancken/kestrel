import type { ConnectionConfig, ResolvedEnvironment, ResolvedLink } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { explainChoice, type ExplainContext } from '../composables/explain';

// Explain in the database applet from the request inspector (capture spec §8.4, 13.20e): a captured query goes on the
// one connection linked to the site's environment that fits, else the user picks one of the saved ones that fit. With
// none that fits, or a driver no engine runs, Explain isn't offered at all.

const connection = (id: string, engine: ConnectionConfig['engine']): ConnectionConfig =>
  ({ id, name: id, engine, database: 'shop', environment: 'local' }) as ConnectionConfig;

const placeLinking = (...targetIds: string[]): ResolvedEnvironment =>
  ({
    project: { id: 'p1', name: 'shop' },
    environment: { key: 'local', name: 'Local', tag: 'local' },
    links: targetIds.map(
      (targetId) => ({ applet: 'database', kind: 'connection', targetId }) as ResolvedLink,
    ),
  }) as unknown as ResolvedEnvironment;

const query = { sql: 'select 1', bindings: [], driver: 'mysql', database: 'shop' };

describe('explainChoice', () => {
  it('uses the linked connection that fits', () => {
    const context: ExplainContext = {
      connections: [connection('my', 'mysql'), connection('lite', 'sqlite')],
      place: placeLinking('my'),
    };
    expect(explainChoice(context, query)).toEqual({ kind: 'use', connectionId: 'my' });
  });

  it('asks among the saved connections that fit when the link doesn’t, or there’s no Project', () => {
    const connections = [connection('lite', 'sqlite'), connection('maria', 'mariadb')];
    expect(explainChoice({ connections, place: placeLinking('lite') }, query)).toMatchObject({
      kind: 'picker',
      reason: 'engineMismatch',
      options: [{ connectionId: 'maria' }],
    });
    expect(explainChoice({ connections, place: null }, query)).toMatchObject({
      kind: 'picker',
      reason: 'noProject',
    });
  });

  it('hides Explain when no saved connection fits, or no engine runs the driver', () => {
    expect(explainChoice({ connections: [connection('lite', 'sqlite')], place: null }, query)).toBeNull();
    expect(
      explainChoice(
        { connections: [connection('my', 'mysql')], place: null },
        { ...query, driver: 'sqlsrv' },
      ),
    ).toBeNull();
  });
});
