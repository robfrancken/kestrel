import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { DEFAULT_SAFETY_LADDER, type ExplainNode, type ExplainPlan, type ObjectRef } from '@suite/contracts';
import { afterAll, expect } from 'vitest';

import type { CoreClient } from '@suite/rpc';

import { contract, type TargetName } from './_harness';
import { openFixture, setSafeMode, withItems } from './_harness/live';

// explain.* (WP 4.1, WP 5.9 Visual EXPLAIN). Query lens amendment 3: without `analyze` nothing runs. A plan-only
// explain is gated as the read it is (`EXPLAIN <statement>`); ANALYZE is gated as the statement itself, and asks on a
// protected connection (5.9 §2.1). Both targets plan on SQLite; the ANALYZE cases need an engine that has it.

const ORDERS = { database: 'shop', schema: 'public', name: 'orders', kind: 'table' } as const;

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function folder(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'suite-contract-explain-'));
  dirs.push(dir);
  return dir;
}

/** The connection's safe mode at confirmAll, which no other contract file needs. */
async function confirmAll(core: CoreClient, id: string): Promise<void> {
  const { order: _order, storedSecrets: _s, createdAt: _c, updatedAt: _u, lastUsedAt: _l, ...draft } =
    await core.connections.get({ id });
  void [_order, _s, _c, _u, _l];
  await core.connections.save({ draft: { ...draft, safeMode: 'confirmAll' } });
}

/**
 * SQLite, the only engine the core's target has here, has no ANALYZE ('ANALYZE on SQLite answers UNSUPPORTED'): the
 * ANALYZE cases run on the mock's Postgres fixture, and core/test/explain/plan.test.ts and the integration file cover
 * the core's.
 */
const analyzes = (target: TargetName): boolean => target === 'mock';

/** Every relation the plan reads, depth first. */
function relations(plan: ExplainPlan): ObjectRef[] {
  const found: ObjectRef[] = [];
  const visit = (node: ExplainNode): void => {
    if (node.relation) found.push(node.relation);
    node.children.forEach(visit);
  };
  visit(plan.root);
  return found;
}

contract('explain', ({ test }) => {
  test('plans without running: analyze absent leaves rows unchanged', async ({ core, target }) => {
    const { connectionId, ref } = await withItems(core, target);
    const count = () => core.table.count({ ref, filters: null, mode: 'exact' });
    const before = await count();
    // With a WHERE: SQLite empties a whole table without a plan to show.
    const sql = "DELETE FROM contract_items WHERE label = 'item 1'";
    const result = await core.explain.plan({ connectionId, sessionKey: 'tab:t1', sql });
    expect(result).toMatchObject({ status: 'done', plan: { analyzed: false } });
    if (result.status !== 'done') return;
    // Nothing ran, so there are no actual rows to miss an estimate by.
    expect(result.plan.highlights.map((h) => h.kind)).not.toContain('estimateMiss');
    expect(relations(result.plan).map((r) => r.name)).toContain('contract_items');
    expect(await count()).toEqual(before);
  });

  test('relations carry the connection id', async ({ core, target }) => {
    const { connectionId, ref } = await withItems(core, target);
    const result = await core.explain.plan({ connectionId, sessionKey: 'tab:t1', sql: 'SELECT * FROM contract_items' });
    if (result.status !== 'done') throw new Error('A plan-only SELECT asks nothing with the safe mode off');
    expect(relations(result.plan).map((r) => r.name)).toContain('contract_items');
    for (const relation of relations(result.plan))
      expect(relation).toMatchObject({ connectionId, database: ref.database });
  });

  test('a plan-only explain of a write asks nothing, even on readOnly', async ({ core, target }) => {
    const { connectionId } = await withItems(core, target);
    await setSafeMode(core, connectionId, 'readOnly');
    await expect(
      core.explain.plan({ connectionId, sessionKey: 'tab:t1', sql: 'DELETE FROM contract_items' }),
    ).resolves.toMatchObject({ status: 'done', plan: { analyzed: false } });
  });

  test('a plan-only explain asks at confirmAll, as the EXPLAIN it is', async ({ core, target }) => {
    const { connectionId } = await withItems(core, target);
    await confirmAll(core, connectionId);
    const params = { connectionId, sessionKey: 'tab:t1' as const, sql: 'SELECT * FROM contract_items' };
    const asked = await core.explain.plan(params);
    expect(asked).toMatchObject({
      status: 'needsConfirmation',
      level: 'confirmAll',
      statements: [expect.objectContaining({ sql: 'EXPLAIN QUERY PLAN SELECT * FROM contract_items' })],
    });
    if (asked.status !== 'needsConfirmation') return;
    await expect(core.explain.plan({ ...params, confirmationToken: asked.token })).resolves.toMatchObject({
      status: 'done',
      plan: { analyzed: false },
    });
  });

  test('refuses more than one statement', async ({ core, target }) => {
    const { connectionId, ref } = await withItems(core, target);
    await expect(
      core.explain.plan({ connectionId, sessionKey: 'tab:t1', sql: 'SELECT 1; DELETE FROM contract_items' }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'oneStatement' } });
    expect(await core.table.count({ ref, filters: null, mode: 'exact' })).toMatchObject({ count: 3 });
  });

  test('ANALYZE on SQLite answers UNSUPPORTED', async ({ core, target }) => {
    const { connectionId, ref } = await withItems(core, target);
    await expect(
      core.explain.plan({ connectionId, sessionKey: 'tab:t1', sql: 'DELETE FROM contract_items', analyze: true }),
    ).rejects.toMatchObject({ code: 'UNSUPPORTED' });
    expect(await core.table.count({ ref, filters: null, mode: 'exact' })).toMatchObject({ count: 3 });
  });

  test(
    'explain.running plans one whole running statement',
    async ({ core }) => {
      const connectionId = await openFixture(core, 'prod-eu');
      await expect(core.explain.running({ connectionId, processId: '4102' })).resolves.toMatchObject({
        plan: { analyzed: false },
      });
    },
    { mockOnly: '5.10' },
  );

  test('ANALYZE of a write asks for confirmation', async ({ core, target }) => {
    if (!analyzes(target)) return;
    const connectionId = await openFixture(core, 'prod-eu');
    const params = {
      connectionId,
      sessionKey: 'tab:t1' as const,
      sql: 'DELETE FROM orders WHERE id = 1',
      analyze: true,
    };
    const asked = await core.explain.plan(params);
    expect(asked).toMatchObject({ status: 'needsConfirmation', environment: 'production' });
    if (asked.status !== 'needsConfirmation') return;
    await expect(core.explain.plan({ ...params, confirmationToken: asked.token })).resolves.toMatchObject({
      status: 'done',
      plan: { analyzed: true },
    });
  });

  test('ANALYZE of a write is rejected on readOnly', async ({ core, target }) => {
    if (!analyzes(target)) return;
    const connectionId = await openFixture(core, 'prod-eu');
    await setSafeMode(core, connectionId, 'readOnly');
    const params = { connectionId, sessionKey: 'tab:t1' as const, sql: 'DELETE FROM orders WHERE id = 1' };
    await expect(core.explain.plan({ ...params, analyze: true })).rejects.toMatchObject({
      code: 'READ_ONLY_VIOLATION',
    });
    await expect(core.explain.plan(params)).resolves.toMatchObject({ status: 'done' });
  });

  test('ANALYZE of a SELECT on a protected connection asks', async ({ core, target }) => {
    if (!analyzes(target)) return;
    // prod-eu is tagged production, whose `execute` rung is above allow by default: it is protected.
    const connectionId = await openFixture(core, 'prod-eu');
    const params = { connectionId, sessionKey: 'tab:t1' as const, sql: 'SELECT * FROM orders' };
    await expect(core.explain.plan(params)).resolves.toMatchObject({ status: 'done' });
    const asked = await core.explain.plan({ ...params, analyze: true });
    expect(asked).toMatchObject({
      status: 'needsConfirmation',
      statements: [expect.objectContaining({ sql: 'SELECT * FROM orders' })],
    });
    if (asked.status !== 'needsConfirmation') return;
    await expect(
      core.explain.plan({ ...params, analyze: true, confirmationToken: asked.token }),
    ).resolves.toMatchObject({ status: 'done', plan: { analyzed: true } });
    // A ladder that lets production run anything leaves it unprotected, so a SELECT runs as the editor's would.
    const ladder = structuredClone(DEFAULT_SAFETY_LADDER);
    ladder.production.execute = 'allow';
    await core.settings.set({ key: 'safety.ladder', value: ladder });
    await expect(core.explain.plan({ ...params, analyze: true })).resolves.toMatchObject({
      status: 'done',
      plan: { analyzed: true },
    });
  });

  test("a plan-only explain's token cannot confirm ANALYZE", async ({ core, target }) => {
    if (!analyzes(target)) return;
    const connectionId = await openFixture(core, 'prod-eu');
    const levels = (await core.settings.get())['safety.defaultLevels'];
    await core.settings.set({ key: 'safety.defaultLevels', value: { ...levels, production: 'confirmAll' } });
    const params = { connectionId, sessionKey: 'tab:t1' as const, sql: 'SELECT * FROM orders' };
    const asked = await core.explain.plan(params);
    expect(asked).toMatchObject({
      status: 'needsConfirmation',
      level: 'confirmAll',
      statements: [expect.objectContaining({ sql: 'EXPLAIN SELECT * FROM orders' })],
    });
    if (asked.status !== 'needsConfirmation') return;
    await expect(
      core.explain.plan({ ...params, analyze: true, confirmationToken: asked.token }),
    ).rejects.toMatchObject({ code: 'CONFIRMATION_INVALID' });
  });

  test(
    'explain.export writes only a path chosen in the save dialog, with its format’s extension',
    async ({ core, target, chooseFiles }) => {
      const dir = folder();
      const file = path.join(dir, 'plan.json');
      for (const wrong of ['plan.json', path.join(dir, 'plan.svg')])
        await expect(core.explain.export({ path: wrong, format: 'json', data: '{}' })).rejects.toMatchObject({
          code: 'INVALID_INPUT',
        });
      if (target === 'core')
        await expect(core.explain.export({ path: file, format: 'json', data: '{}' })).rejects.toMatchObject({
          code: 'INVALID_INPUT',
          data: { reason: 'notChosen' },
        });
      await chooseFiles([file], 'write');
      expect(await core.explain.export({ path: file, format: 'json', data: '{}\n' })).toBeNull();
      if (target === 'core') expect(readFileSync(file, 'utf8')).toBe('{}\n');
    },
  );
});
