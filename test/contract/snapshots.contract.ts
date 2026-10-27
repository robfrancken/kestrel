import type { EnvironmentTag } from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';
import { expect } from 'vitest';

import { contract } from './_harness';
import { sqliteConnection } from './_harness/live';

// snapshots.* (capture and snapshot design §9–§14, 2.34.0). Owners: WP 13.19a (snapshots, restores, plans and the
// gate), 13.19b (the step diff), 13.19c (masked clones). Cases run on a SQLite connection tagged `local` on both
// targets; copies of it with other tags stand in for staging and production. Bounds run on both targets now: the RPC
// server refuses them before any handler.

const SNAPSHOT_ID = '0192f3a4-7b2c-4d4e-8f90-1a2b3c4d5e6f';

/** A copy of a saved connection with another name and environment tag; its id. */
async function copyTagged(core: CoreClient, id: string, environment: EnvironmentTag): Promise<string> {
  const config = await core.connections.get({ id });
  const {
    id: _id,
    order: _order,
    storedSecrets: _s,
    createdAt: _c,
    updatedAt: _u,
    lastUsedAt: _l,
    ...draft
  } = config;
  void [_id, _order, _s, _c, _u, _l];
  return (
    await core.connections.save({ draft: { ...draft, name: `${config.name} (${environment})`, environment } })
  ).id;
}

/** Plans and applies; resolves with the snapshots.changed it caused. */
async function applied(core: CoreClient, planId: string) {
  const changed = new Promise<{ snapshotId: string; reason: string }>((resolve) => {
    const off = core.on('snapshots.changed', (payload) => {
      off();
      resolve(payload);
    });
  });
  await core.snapshots.apply({ planId });
  return changed;
}

const refusal = (reason: string) => ({ code: 'INVALID_INPUT', data: { reason } });

contract('snapshots', ({ test }) => {
  test('refuses unbounded params before anything runs', async ({ core }) => {
    const refused = (call: Promise<unknown>) => expect(call).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await refused(core.snapshots.list({ siteId: 's'.repeat(65) }));
    await refused(core.snapshots.plan({ action: 'remove', snapshotId: '../x' }));
    await refused(core.snapshots.plan({ action: 'create', connectionId: 'c', database: 'd'.repeat(257) }));
    await refused(
      core.snapshots.plan({
        action: 'clone',
        from: {
          connectionId: 'c',
          database: 'shop',
          tables: Array.from({ length: 1001 }, (_, n) => `t${n}`),
        },
        into: { connectionId: 'c', database: 'shop' },
        masking: 'project',
      }),
    );
    await refused(
      core.snapshots.plan({
        action: 'clone',
        from: { connectionId: 'c', database: 'shop' },
        into: { connectionId: 'c', database: 'shop' },
        masking: 'rules',
      } as never),
    );
    await refused(core.snapshots.apply({ planId: 'p'.repeat(65) }));
    await refused(core.snapshots.diff.get({ diffId: 'D1' }));
  });

  test(
    'takes a snapshot of a local database, lists it, and removes it, telling every window',
    async ({ core, target, openWindow }) => {
      const connectionId = await sqliteConnection(core, target);
      const other = openWindow('other');
      const seen: string[] = [];
      other.on('snapshots.changed', ({ reason }) => seen.push(reason));
      const plan = await core.snapshots.plan({
        action: 'create',
        connectionId,
        database: 'main',
        label: 'Before',
      });
      expect(plan).toMatchObject({ action: 'create', target: null, masking: [] });
      const { snapshotId, reason } = await applied(core, plan.planId);
      expect(reason).toBe('created');
      const [listed] = await core.snapshots.list({ connectionId });
      expect(listed).toMatchObject({ id: snapshotId, kind: 'restorable', engine: 'sqlite', label: 'Before' });
      const removing = await core.snapshots.plan({ action: 'remove', snapshotId });
      expect(await applied(core, removing.planId)).toEqual({ snapshotId, reason: 'removed' });
      expect(await core.snapshots.list({ connectionId })).toEqual([]);
      await expect.poll(() => seen).toEqual(['created', 'removed']);
    },
    { mockOnly: '13.19a' },
  );

  test(
    'writes only to local databases: any other is targetNotLocal, before a plan',
    async ({ core, target }) => {
      const local = await sqliteConnection(core, target);
      const staging = await copyTagged(core, local, 'staging');
      await expect(
        core.snapshots.plan({ action: 'create', connectionId: staging, database: 'main' }),
      ).rejects.toMatchObject(refusal('targetNotLocal'));
      const { snapshotId } = await applied(
        core,
        (await core.snapshots.plan({ action: 'create', connectionId: local, database: 'main' })).planId,
      );
      await expect(
        core.snapshots.plan({
          action: 'restore',
          snapshotId,
          into: { connectionId: staging, database: 'main' },
        }),
      ).rejects.toMatchObject(refusal('targetNotLocal'));
    },
    { mockOnly: '13.19a' },
  );

  test(
    'refuses a plan it doesn’t hold with PREVIEW_REQUIRED, and an unknown snapshot with NOT_FOUND',
    async ({ core }) => {
      await expect(core.snapshots.apply({ planId: 'plan-nope' })).rejects.toMatchObject({
        code: 'PREVIEW_REQUIRED',
      });
      await expect(core.snapshots.plan({ action: 'remove', snapshotId: SNAPSHOT_ID })).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
    },
    { mockOnly: '13.19a' },
  );

  test(
    'clones only masked, and never from production',
    async ({ core, target }) => {
      const local = await sqliteConnection(core, target);
      const into = { connectionId: local, database: 'main' };
      const production = await copyTagged(core, local, 'production');
      const staging = await copyTagged(core, local, 'staging');
      const from = (connectionId: string) => ({ connectionId, database: 'main' });
      await expect(
        core.snapshots.plan({ action: 'clone', from: from(production), into, masking: 'project' }),
      ).rejects.toMatchObject(refusal('productionSource'));
      await expect(
        core.snapshots.plan({ action: 'clone', from: from(staging), into, masking: 'none' }),
      ).rejects.toMatchObject(refusal('maskingRequired'));
    },
    { mockOnly: '13.19c' },
  );

  test(
    'answers NOT_FOUND for a diff it doesn’t keep',
    async ({ core }) => {
      await expect(core.snapshots.diff.get({ diffId: SNAPSHOT_ID })).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
    },
    { mockOnly: '13.19b' },
  );
});
