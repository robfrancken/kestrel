import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { DEFAULT_SAFETY_LADDER, type ExplainNode, type ExplainPlan, type ObjectRef } from '@suite/contracts';
import { afterAll, expect } from 'vitest';

import { contract } from './_harness';
import { openFixture, setSafeMode } from './_harness/live';

// explain.* (WP 4.1, frozen for WP 5.9 Visual EXPLAIN). The core answers UNSUPPORTED until 5.9, so every case is
// mock-only. Query lens amendment 3: without `analyze` nothing runs. A plan-only explain is gated as the read it is
// (`EXPLAIN <statement>`); ANALYZE is gated as the statement itself, and asks on a protected connection (5.9 §2.1).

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
  test(
    'plans without running: analyze absent leaves rows unchanged',
    async ({ core }) => {
      const connectionId = await openFixture(core, 'prod-eu');
      const count = () =>
        core.table.count({ ref: { connectionId, ...ORDERS }, filters: null, mode: 'exact' });
      const before = await count();
      const result = await core.explain.plan({
        connectionId,
        sessionKey: 'tab:t1',
        sql: 'DELETE FROM orders',
      });
      expect(result).toMatchObject({ status: 'done', plan: { analyzed: false } });
      if (result.status !== 'done') return;
      // Nothing ran, so there are no actual rows to miss an estimate by.
      expect(result.plan.highlights.map((h) => h.kind)).not.toContain('estimateMiss');
      expect(relations(result.plan).map((r) => r.name)).toContain('orders');
      expect(await count()).toEqual(before);
    },
    { mockOnly: '5.9' },
  );

  test(
    'relations carry the connection id',
    async ({ core }) => {
      const connectionId = await openFixture(core, 'prod-eu');
      const result = await core.explain.plan({
        connectionId,
        sessionKey: 'tab:t1',
        sql: 'SELECT * FROM orders',
      });
      if (result.status !== 'done') throw new Error('A plan-only SELECT asks nothing at confirmWrites');
      expect(relations(result.plan).length).toBeGreaterThan(0);
      for (const relation of relations(result.plan))
        expect(relation).toMatchObject({ connectionId, database: 'shop' });
    },
    { mockOnly: '5.9' },
  );

  test(
    'ANALYZE of a write asks for confirmation',
    async ({ core }) => {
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
    },
    { mockOnly: '5.9' },
  );

  test(
    'ANALYZE of a write is rejected on readOnly',
    async ({ core }) => {
      const connectionId = await openFixture(core, 'prod-eu');
      await setSafeMode(core, connectionId, 'readOnly');
      const params = { connectionId, sessionKey: 'tab:t1' as const, sql: 'DELETE FROM orders WHERE id = 1' };
      await expect(core.explain.plan({ ...params, analyze: true })).rejects.toMatchObject({
        code: 'READ_ONLY_VIOLATION',
      });
      await expect(core.explain.plan(params)).resolves.toMatchObject({ status: 'done' });
    },
    { mockOnly: '5.9' },
  );

  test(
    'ANALYZE of a SELECT on a protected connection asks',
    async ({ core }) => {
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
    },
    { mockOnly: '5.9' },
  );

  test(
    'a plan-only explain asks at confirmAll, and its token cannot confirm ANALYZE',
    async ({ core }) => {
      const connectionId = await openFixture(core, 'prod-eu');
      const levels = (await core.settings.get())['safety.defaultLevels'];
      await core.settings.set({
        key: 'safety.defaultLevels',
        value: { ...levels, production: 'confirmAll' },
      });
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
      const again = await core.explain.plan(params);
      if (again.status !== 'needsConfirmation') throw new Error('confirmAll asks for every plan');
      await expect(core.explain.plan({ ...params, confirmationToken: again.token })).resolves.toMatchObject({
        status: 'done',
        plan: { analyzed: false },
      });
    },
    { mockOnly: '5.9' },
  );

  test(
    'refuses more than one statement',
    async ({ core }) => {
      const connectionId = await openFixture(core, 'prod-eu');
      await expect(
        core.explain.plan({ connectionId, sessionKey: 'tab:t1', sql: 'SELECT 1; DELETE FROM orders' }),
      ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'oneStatement' } });
      await expect(core.explain.running({ connectionId, processId: '4102' })).resolves.toMatchObject({
        plan: { analyzed: false },
      });
    },
    { mockOnly: '5.9' },
  );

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
    { mockOnly: '5.9' },
  );
});
