import type { EventPayload } from '@suite/contracts';
import { fakeSql } from '@suite/driver-api';
import type { CoreClient } from '@suite/rpc';
import { describe, expect, it, vi } from 'vitest';

import { connectWindow, startWithConnection } from '../safety/core';

// query.* handlers (spec 02 §5.10) through startCore and a real RPC client.

function finishedRun(client: CoreClient, runId: string): Promise<EventPayload<'query.runFinished'>> {
  return new Promise((resolve) =>
    client.on('query.runFinished', (event) => {
      if (event.runId === runId) resolve(event);
    }),
  );
}

describe('query.run', () => {
  it('starts a run and streams its events to the window that asked', async () => {
    const { client, core } = startWithConnection();
    const other = connectWindow(core, 'other').client;
    const seen: string[] = [];
    other.on('query.statementStarted', () => seen.push('other'));
    await client.connections.open({ id: 'conn-1' });
    const started = await client.query.run({
      connectionId: 'conn-1',
      sessionKey: 'tab:t1',
      sql: 'SELECT 1 AS a; SELECT 2 AS b',
      sqlOffset: 0,
    });
    if (started.status !== 'started') throw new Error('expected the run to start');
    const finished: EventPayload<'query.statementFinished'>[] = [];
    client.on('query.statementFinished', (e) => finished.push(e));
    await expect(finishedRun(client, started.runId)).resolves.toMatchObject({ status: 'ok' });
    expect(finished.map((f) => f.status)).toEqual(['ok', 'ok']);
    expect(seen).toEqual([]);
  });

  it('returns the confirmation the gate asks for, then runs with its token', async () => {
    const { client } = startWithConnection({ config: { safeMode: 'confirmAll' } });
    await client.connections.open({ id: 'conn-1' });
    const params = {
      connectionId: 'conn-1',
      sessionKey: 'tab:t1' as const,
      sql: 'SELECT 1 AS a',
      sqlOffset: 0,
    };
    const confirmation = await client.query.run(params);
    if (confirmation.status !== 'needsConfirmation') throw new Error('expected a confirmation');
    expect(confirmation).toMatchObject({ level: 'confirmAll', connectionName: 'Fake' });
    const started = await client.query.run({ ...params, confirmationToken: confirmation.token });
    expect(started.status).toBe('started');
    await expect(
      client.query.run({ ...params, confirmationToken: confirmation.token }),
    ).rejects.toMatchObject({
      code: 'CONFIRMATION_INVALID',
    });
  });

  it('rejects NOT_FOUND for a connection that is not open, and READ_ONLY_VIOLATION on a read-only one', async () => {
    const { client } = startWithConnection({ config: { safeMode: 'readOnly' } });
    const params = { connectionId: 'conn-1', sessionKey: 'tab:t1' as const, sql: 'BEGIN', sqlOffset: 0 };
    await expect(client.query.run(params)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await client.connections.open({ id: 'conn-1' });
    await expect(client.query.run(params)).rejects.toMatchObject({ code: 'READ_ONLY_VIOLATION' });
  });
});

describe('query.cancel', () => {
  it('cancels a run, ignores unknown runs, and refuses another window', async () => {
    const { client, core } = startWithConnection();
    const other = connectWindow(core, 'other').client;
    await client.connections.open({ id: 'conn-1' });
    const started = await client.query.run({
      connectionId: 'conn-1',
      sessionKey: 'tab:t1',
      sql: fakeSql.sleep(10),
      sqlOffset: 0,
    });
    if (started.status !== 'started') throw new Error('expected the run to start');
    const done = finishedRun(client, started.runId);
    await new Promise((resolve) => setTimeout(resolve, 30));
    await expect(other.query.cancel({ runId: started.runId })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await client.query.cancel({ runId: started.runId });
    await expect(done).resolves.toMatchObject({ status: 'cancelled' });
    await expect(client.query.cancel({ runId: 'run_unknown' })).resolves.toBeNull();
  });

  it('cancels the runs of a window whose port closes', async () => {
    const { core } = startWithConnection();
    const watcher = connectWindow(core, 'watcher').client;
    const { client, close } = (() => {
      const [a, b] = createPair();
      core.connect(b);
      return { client: a.client, close: a.close };
    })();
    await client.connections.open({ id: 'conn-1' });
    await watcher.connections.open({ id: 'conn-1' });
    const started = await client.query.run({
      connectionId: 'conn-1',
      sessionKey: 'tab:t1',
      sql: fakeSql.sleep(10),
      sqlOffset: 0,
    });
    if (started.status !== 'started') throw new Error('expected the run to start');
    const states: string[] = [];
    watcher.on('session.state', (s) => {
      if (s.sessionKey === 'tab:t1') states.push(s.busy ? 'busy' : 'idle');
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    const at = Date.now();
    close();
    await vi.waitFor(() => expect(states).toContain('idle'), { timeout: 1000 });
    expect(Date.now() - at).toBeLessThan(1000);
  });
});

import { createCoreClient, createMemoryPair } from '@suite/rpc';

/** A window whose port can be closed, as when it goes away. */
function createPair() {
  const [clientEnd, serverEnd] = createMemoryPair();
  return [
    {
      client: createCoreClient(clientEnd, { windowId: 'closing', validateResults: true }),
      close: () => clientEnd.close(),
    },
    serverEnd,
  ] as const;
}
