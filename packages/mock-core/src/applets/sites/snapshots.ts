import type { Snapshot } from '@suite/contracts';

import { CONNECTION_IDS } from '#mock-core/fixtures/connections';
import { storeOf } from '#mock-core/runtime/snapshot-targets';
import type { MockState } from '#mock-core/runtime/state';
import { FEATURE_X_BRANCH, SITE_IDS } from './fixtures';

// The `sites` scenario's branch snapshots (capture and snapshot design §10.1, WP 13.19d): feature-x's seeded snapshot,
// taken after its seeding, and one the user took before a migration, both of its own database on dev-maria.

const HOUR = 60 * 60 * 1000;

export function seedSiteSnapshots(mock: MockState): void {
  const ago = (ms: number) => new Date(mock.now().getTime() - ms).toISOString();
  const snapshot = (patch: Partial<Snapshot> & Pick<Snapshot, 'id'>): Snapshot => ({
    kind: 'restorable',
    engine: 'mariadb',
    connectionId: CONNECTION_IDS.devMaria,
    database: FEATURE_X_BRANCH.database!.name,
    method: 'dump',
    label: null,
    origin: 'seeded',
    siteId: SITE_IDS.featureX,
    bytes: 2_400_000,
    createdAt: ago(26 * HOUR),
    ...patch,
  });
  const { snapshots } = storeOf(mock);
  for (const each of [
    snapshot({ id: '0191f0a0-0000-7000-8000-00000000f001' }),
    snapshot({
      id: '0191f0a0-0000-7000-8000-00000000f002',
      label: 'Before the refunds migration',
      origin: 'user',
      siteId: null,
      bytes: 2_650_000,
      createdAt: ago(2 * HOUR),
    }),
  ])
    snapshots.set(each.id, each);
}
