import { DIFF_OBJECT_KINDS, type DiffOptions } from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';
import { describe, expect, it } from 'vitest';

import { ids, open, setup } from './helpers';

// diff.* in the mock core (WP 5.12 plan §2.8): enough of the contract for the Schema diff tab's browser specs to mean
// something. The ignore flags and kinds filter the fixture items, renames pair them, the Laravel text is what the core
// writes, the huge scenario gives a diff long enough for the virtualised tree, and staging-shop's apply always finds
// its target changed.

const OPTIONS: DiffOptions = {
  ignoreWhitespace: false,
  ignoreColumnOrder: true,
  ignoreComments: false,
  ignoreOwner: true,
  ignoreGrants: true,
  ignoreTablespace: true,
  kinds: [...DIFF_OBJECT_KINDS],
  renames: [],
};

const compare = (core: CoreClient, connectionId: string, options: Partial<DiffOptions> = {}) =>
  core.diff.compare({
    source: { connectionId, database: 'shop', schema: 'public' },
    target: { connectionId, database: 'shop', schema: 'public' },
    options: { ...OPTIONS, ...options },
  });

const names = (items: { kind: string; change: string; name: string }[]) =>
  items.map((i) => `${i.kind}:${i.change}:${i.name}`);

describe('diff.compare', () => {
  it('hides a comment-only change with ignoreComments, and a whitespace-only one with ignoreWhitespace', async () => {
    const { core, close } = setup();
    await open(core, ids.prodEu);
    const all = names((await compare(core, ids.prodEu)).items);
    expect(all).toEqual(
      expect.arrayContaining(['column:changed:total', 'routine:changed:order_total(integer)']),
    );
    const quiet = names(
      (await compare(core, ids.prodEu, { ignoreComments: true, ignoreWhitespace: true })).items,
    );
    expect(quiet).not.toContain('column:changed:total');
    expect(quiet).not.toContain('routine:changed:order_total(integer)');
    close();
  });

  it('pairs a renamed table the user matched into one changed item', async () => {
    const { core, close } = setup();
    await open(core, ids.prodEu);
    const renames = [{ kind: 'table' as const, table: null, source: 'audit_log', target: 'legacy_orders' }];
    const items = names((await compare(core, ids.prodEu, { renames })).items);
    expect(items).toContain('table:changed:audit_log');
    expect(items).not.toContain('table:added:audit_log');
    expect(items).not.toContain('table:removed:legacy_orders');
    close();
  });

  it('gives a diff of 2,000 items in the huge scenario', async () => {
    const { core, close } = setup({ scenario: 'huge' });
    await open(core, ids.prodEu);
    const diff = await compare(core, ids.prodEu);
    expect(diff.items.length).toBeGreaterThanOrEqual(2000);
    expect(new Set(diff.items.map((i) => i.id)).size).toBe(diff.items.length);
    close();
  });
});

describe('diff.script', () => {
  it('writes the Laravel migration the core writes: DB::unprepared with each statement in a nowdoc', async () => {
    const { core, close } = setup();
    await open(core, ids.prodEu);
    const diff = await compare(core, ids.prodEu);
    const { text, statements } = await core.diff.script({
      diffId: diff.diffId,
      selection: diff.items.map((i) => i.id),
      format: 'laravel',
    });
    for (const sql of statements) expect(text).toContain(`DB::unprepared(<<<'SQL'\n${sql}\nSQL);`);
    close();
  });
});

describe('diff.apply', () => {
  it('finds the target changed on staging-shop, every time', async () => {
    const { core, close } = setup();
    await open(core, ids.stagingShop);
    const diff = await compare(core, ids.stagingShop);
    await expect(
      core.diff.apply({ diffId: diff.diffId, selection: diff.items.map((i) => i.id) }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'targetChanged' } });
    close();
  });
});
