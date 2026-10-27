import type { SnapshotAction } from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';
import { afterEach, describe, expect, it } from 'vitest';

import { MOCK_DIFF_ID } from '../src/testing';
import { ids, setup, until } from './helpers';

// snapshots.* in the mock (capture and snapshot design §9–§14, 2.34.0): the twin of WPs 13.19a–c. The default
// scenario's local.sqlite (linked to shop's local environment) and dev-maria (unlinked, development) are local
// targets; staging-shop and prod-eu aren't. A step diff (review 14.14) is seeded under MOCK_DIFF_ID.

let teardown: (() => void) | null = null;
afterEach(() => {
  teardown?.();
  teardown = null;
});

function mock() {
  const env = setup();
  teardown = env.close;
  return env;
}

const failure = (promise: Promise<unknown>): Promise<unknown> =>
  promise.then(
    () => null,
    (error: unknown) => error,
  );

/** Answers every confirm prompt: `typed` types what it expects. */
function confirmAll(core: CoreClient): void {
  core.on('prompt.request', (prompt) => {
    if (prompt.kind !== 'confirm') return;
    void core.prompts.respond({
      promptId: prompt.promptId,
      response: { kind: 'confirm', confirmed: true, typedText: prompt.typed?.expected },
    });
  });
}

/** Plans and applies `action`; resolves with the snapshot id its snapshots.changed names. */
async function run(core: CoreClient, action: SnapshotAction): Promise<string> {
  const plan = await core.snapshots.plan(action);
  const changed = new Promise<string>((resolve) => {
    const off = core.on('snapshots.changed', ({ snapshotId }) => {
      off();
      resolve(snapshotId);
    });
  });
  await core.snapshots.apply({ planId: plan.planId });
  return changed;
}

const sqlite = { connectionId: ids.localSqlite, database: 'main' };

describe('restorable snapshots', () => {
  it('takes one of a local database, lists it newest first, and removes it', async () => {
    const { core } = mock();
    const plan = await core.snapshots.plan({ action: 'create', ...sqlite, label: 'Before refunds' });
    expect(plan).toMatchObject({
      action: 'create',
      target: null,
      masking: [],
      confirmation: null,
    });
    expect(plan.steps.length).toBeGreaterThan(0);
    const first = await run(core, { action: 'create', ...sqlite, label: 'Before refunds' });
    const second = await run(core, { action: 'create', ...sqlite });
    const list = await core.snapshots.list({ connectionId: ids.localSqlite });
    expect(list.map((s) => s.id)).toEqual([second, first]);
    expect(list[1]).toMatchObject({
      kind: 'restorable',
      engine: 'sqlite',
      method: 'file',
      label: 'Before refunds',
      origin: 'user',
      database: 'main',
    });
    await run(core, { action: 'remove', snapshotId: first });
    expect((await core.snapshots.list({})).map((s) => s.id)).toEqual([second]);
  });

  it('restores into a new database, and asks for the name when it replaces one', async () => {
    const { core } = mock();
    confirmAll(core);
    const snapshotId = await run(core, {
      action: 'create',
      connectionId: ids.devMaria,
      database: 'shop_dev',
    });
    const fresh = await core.snapshots.plan({
      action: 'restore',
      snapshotId,
      into: { connectionId: ids.devMaria, database: 'shop_copy' },
    });
    expect(fresh.target).toEqual({
      connectionName: 'dev-maria',
      database: 'shop_copy',
      environment: 'development',
      replaced: false,
    });
    const replacing = await core.snapshots.plan({
      action: 'restore',
      snapshotId,
      into: { connectionId: ids.devMaria, database: 'shop_dev' },
    });
    expect(replacing.target?.replaced).toBe(true);
    const typed: string[] = [];
    core.on('prompt.request', (prompt) => {
      if (prompt.kind === 'confirm' && prompt.typed) typed.push(prompt.typed.expected);
    });
    const restored = new Promise((resolve) => core.on('snapshots.changed', resolve));
    await core.snapshots.apply({ planId: replacing.planId });
    expect(await restored).toEqual({ snapshotId, reason: 'restored' });
    expect(typed).toEqual(['shop_dev']);
  });

  it('refuses a target that isn’t local before it plans, a snapshot’s own database included', async () => {
    const { core } = mock();
    expect(
      await failure(
        core.snapshots.plan({ action: 'create', connectionId: ids.stagingShop, database: 'shop' }),
      ),
    ).toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'targetNotLocal' } });
    const snapshotId = await run(core, { action: 'create', ...sqlite });
    for (const connectionId of [ids.stagingShop, ids.prodEu])
      expect(
        await failure(
          core.snapshots.plan({ action: 'restore', snapshotId, into: { connectionId, database: 'shop' } }),
        ),
        connectionId,
      ).toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'targetNotLocal' } });
  });

  it('refuses a plan that changed or is unknown with PREVIEW_REQUIRED', async () => {
    const { core } = mock();
    const snapshotId = await run(core, { action: 'create', ...sqlite });
    const plan = await core.snapshots.plan({ action: 'remove', snapshotId });
    await run(core, { action: 'remove', snapshotId });
    expect(await failure(core.snapshots.apply({ planId: plan.planId }))).toMatchObject({
      code: 'PREVIEW_REQUIRED',
    });
    expect(await failure(core.snapshots.apply({ planId: 'plan-nope' }))).toMatchObject({
      code: 'PREVIEW_REQUIRED',
    });
  });

  it('answers NOT_FOUND for an unknown snapshot or connection', async () => {
    const { core } = mock();
    const snapshotId = '0192f3a4-7b2c-4d4e-8f90-1a2b3c4d5e6f';
    expect(await failure(core.snapshots.plan({ action: 'remove', snapshotId }))).toMatchObject({
      code: 'NOT_FOUND',
    });
    expect(
      await failure(core.snapshots.plan({ action: 'create', connectionId: 'nope', database: 'main' })),
    ).toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe('clones (workflow 11)', () => {
  const clone = (
    from: string,
    into = { connectionId: ids.devMaria, database: 'shop_masked' },
  ): SnapshotAction => ({
    action: 'clone',
    from: { connectionId: from, database: 'shop', tables: ['customers', 'orders'] },
    into,
    masking: 'project',
  });

  it('plans a masked clone from staging: masked columns with reasons, and what to check by hand', async () => {
    const { core } = mock();
    const plan = await core.snapshots.plan(clone(ids.stagingShop));
    expect(plan.target).toMatchObject({
      connectionName: 'dev-maria',
      database: 'shop_masked',
      replaced: false,
    });
    expect(plan.masking).toEqual(
      expect.arrayContaining([
        { table: 'customers', column: 'email', fn: 'email', reason: 'name' },
        { table: 'customers', column: 'full_name', fn: 'name', reason: 'name' },
        { table: 'customers', column: 'phone', fn: 'phone', reason: 'name' },
      ]),
    );
    expect(plan.checkByHand).toContainEqual({ table: 'customers', column: 'preferences' });
    // The stream goes through no file: a dump piped into the restore, then the masking statements.
    expect(plan.steps.some((step) => step.argv !== null)).toBe(true);
    expect(plan.steps.some((step) => step.sql?.startsWith('UPDATE') ?? false)).toBe(true);
    expect(JSON.stringify(plan.steps)).not.toMatch(/password=|PGPASSWORD|-p\S/);
  });

  it('refuses a production source, and an unmasked clone from anywhere but a local database', async () => {
    const { core } = mock();
    expect(await failure(core.snapshots.plan(clone(ids.prodEu)))).toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'productionSource' },
    });
    expect(
      await failure(core.snapshots.plan({ ...clone(ids.stagingShop), masking: 'none' } as SnapshotAction)),
    ).toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'maskingRequired' } });
    expect(
      await failure(core.snapshots.plan(clone(ids.stagingShop, { connectionId: ids.prodEu, database: 'x' }))),
    ).toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'targetNotLocal' } });
  });

  it('asks at least for a confirm when the source isn’t local, naming it', async () => {
    const { core } = mock();
    const prompts: string[] = [];
    core.on('prompt.request', (prompt) => {
      if (prompt.kind !== 'confirm') return;
      prompts.push(prompt.summary ?? '');
      void core.prompts.respond({
        promptId: prompt.promptId,
        response: { kind: 'confirm', confirmed: true },
      });
    });
    const plan = await core.snapshots.plan(clone(ids.stagingShop));
    const { jobId } = await core.snapshots.apply({ planId: plan.planId });
    expect(jobId).not.toBe('');
    await until(() => prompts.length > 0);
    expect(prompts[0]).toContain('staging-shop');
  });
});

describe('step diffs (§14)', () => {
  it('serves the seeded diff, and NOT_FOUND for another', async () => {
    const { core } = mock();
    const diff = await core.snapshots.diff.get({ diffId: MOCK_DIFF_ID });
    expect(diff.id).toBe(MOCK_DIFF_ID);
    expect(diff.tables.length).toBeGreaterThan(0);
    // Secret columns never show their values.
    expect(JSON.stringify(diff)).not.toMatch(/\$2y\$/);
    expect(
      await failure(core.snapshots.diff.get({ diffId: '0192f3a4-7b2c-4d4e-8f90-1a2b3c4d5e6f' })),
    ).toMatchObject({ code: 'NOT_FOUND' });
  });
});
