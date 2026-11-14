import type { EventPayload, QueryParams } from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ids, open, record, setup, until } from './helpers';

// query.run's params in the mock (WP 5.13 PR 4): found as the core finds them (sql-tools' findParameters, with the
// query.parameterStyles setting), refused and recorded as the core does. The mock's toy engine runs the values
// inlined, but it reports what the core does for a binding driver: no paramsInlined, unless the text holds
// `-- mock:inline-params`.

let core: CoreClient;
let close: () => void;
beforeEach(async () => {
  ({ core, close } = setup());
  await open(core, ids.localSqlite);
  await open(core, ids.prodEu);
});
afterEach(() => close());

async function run(sql: string, params: QueryParams, connectionId: string = ids.localSqlite) {
  const finished = record(core, ['query.statementFinished', 'query.runFinished']);
  const started = await core.query.run({ connectionId, sessionKey: 'tab:p', sql, sqlOffset: 0, params });
  if (started.status === 'started') await until(() => finished.some((e) => e.name === 'query.runFinished'));
  const statements = finished
    .filter((e) => e.name === 'query.statementFinished')
    .map((e) => e.payload as EventPayload<'query.statementFinished'>);
  return { started, statements };
}

describe('query.run with params in the mock', () => {
  it('runs the values and keeps the placeholders everywhere else; no paramsInlined', async () => {
    const { started, statements } = await run('SELECT :name AS a, ? AS b', { name: "Ada's", '1': 42 });
    expect(started).toMatchObject({ status: 'started', statements: [{ sql: 'SELECT :name AS a, ? AS b' }] });
    expect(statements[0]).toMatchObject({ status: 'ok' });
    expect(statements[0]).not.toHaveProperty('paramsInlined');
  });

  it('says paramsInlined when the text asks with -- mock:inline-params', async () => {
    const { statements } = await run('-- mock:inline-params\nSELECT :a AS a', { a: 1 });
    expect(statements[0]).toMatchObject({ status: 'ok', paramsInlined: true });
  });

  it('uses the parameterStyles setting', async () => {
    await core.settings.set({ key: 'query.parameterStyles', value: ['colonName'] });
    // `?` is no parameter now, so with values sent it is refused: it would take one of them (review of #212).
    await expect(run('SELECT :a AS a, ? AS b', { a: 1 })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'unreportedPlaceholder', text: '?' },
    });
    await expect(run("SELECT :a AS a, '?' AS b", { a: 1 })).resolves.toMatchObject({
      started: { status: 'started' },
    });
    await expect(run('SELECT :a AS a', {})).resolves.toMatchObject({ started: { status: 'started' } });
    await expect(run('SELECT :a AS a, :b AS b', { a: 1 })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'missingParameter', key: 'b' },
    });
  });

  it('history gives each statement only the parameters it uses (review of #212)', async () => {
    await run('SELECT :a AS a; SELECT :b AS b', { a: 1, b: 2 });
    const [second, first] = await core.history.search({ connectionId: ids.localSqlite, limit: 2 });
    expect(first?.sql).toBe('SELECT :a AS a');
    expect(first?.params).toEqual({ a: 1 });
    expect(second?.sql).toBe('SELECT :b AS b');
    expect(second?.params).toEqual({ b: 2 });
  });

  it('refuses an unbindable value', async () => {
    await expect(
      run('SELECT :a AS a', { a: { $t: 'large', kind: 'text', size: 300_000, preview: 'x' } }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'unbindableValue', key: 'a' } });
  });

  it('a token confirms these values only', async () => {
    const ask = (id: number, confirmationToken?: string) =>
      core.query.run({
        connectionId: ids.prodEu,
        sessionKey: 'tab:p',
        sql: 'DELETE FROM orders WHERE id = :id',
        sqlOffset: 0,
        params: { id },
        ...(confirmationToken === undefined ? {} : { confirmationToken }),
      });
    const asked = await ask(1);
    if (asked.status !== 'needsConfirmation') throw new Error('production asks for a write');
    await expect(ask(999, asked.token)).rejects.toMatchObject({ code: 'CONFIRMATION_INVALID' });
    const again = await ask(1);
    if (again.status !== 'needsConfirmation') throw new Error('asks again');
    await expect(ask(1, again.token)).resolves.toMatchObject({ status: 'started' });
  });

  it('history keeps the used values, redacted, and a long one as a preview', async () => {
    await run('SELECT :id AS id, :password AS p, :note AS n', {
      id: 7,
      password: 'hunter2',
      note: 'x'.repeat(5000),
      unused: 1,
    });
    const [entry] = await core.history.search({ connectionId: ids.localSqlite, limit: 1 });
    expect(entry?.params).toEqual({
      id: 7,
      password: '[redacted]',
      note: { $t: 'large', kind: 'text', size: 5000, preview: 'x'.repeat(200) },
    });
  });
});
