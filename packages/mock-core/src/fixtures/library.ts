import type { HistoryEntry, SavedQuery, SavedQueryFolder } from '@freetable/contracts';

import { CONNECTION_IDS } from './connections';

// Saved queries and history a fresh mock starts with, so the history and saved-query panels have content.

export const FIXTURE_FOLDERS: SavedQueryFolder[] = [
  { id: '0191f0a0-0000-7000-8000-00000000c001', name: 'Reports', parentId: null, order: 0 },
  {
    id: '0191f0a0-0000-7000-8000-00000000c002',
    name: 'Monthly',
    parentId: '0191f0a0-0000-7000-8000-00000000c001',
    order: 0,
  },
];

export const FIXTURE_SAVED_QUERIES: SavedQuery[] = [
  {
    id: '0191f0a0-0000-7000-8000-00000000d001',
    name: 'Top customers',
    sql: 'SELECT * FROM customers LIMIT 20;',
    folderId: '0191f0a0-0000-7000-8000-00000000c001',
    connectionId: CONNECTION_IDS.prodEu,
    order: 0,
    createdAt: '2026-09-02T10:00:00.000Z',
    updatedAt: '2026-09-02T10:00:00.000Z',
  },
  {
    id: '0191f0a0-0000-7000-8000-00000000d002',
    name: 'Orders this month',
    sql: "SELECT * FROM orders WHERE ordered_at >= date_trunc('month', now());",
    folderId: '0191f0a0-0000-7000-8000-00000000c002',
    connectionId: null,
    order: 0,
    createdAt: '2026-09-03T10:00:00.000Z',
    updatedAt: '2026-09-03T10:00:00.000Z',
  },
];

const entry = (
  n: number,
  sql: string,
  status: HistoryEntry['status'],
  extra: Partial<HistoryEntry> = {},
): HistoryEntry => ({
  id: `0191f0a0-0000-7000-8000-0000000e${String(n).padStart(4, '0')}`,
  connectionId: CONNECTION_IDS.prodEu,
  connectionName: 'prod-eu',
  database: 'shop',
  sql,
  executedAt: `2026-09-29T1${n}:00:00.000Z`,
  durationMs: 12 * n,
  status,
  rowCount: status === 'ok' ? 20 : null,
  rowsAffected: null,
  errorMessage: status === 'error' ? 'relation "custmers" does not exist' : null,
  origin: 'editor',
  ...extra,
});

export const FIXTURE_HISTORY: HistoryEntry[] = [
  entry(1, 'SELECT * FROM customers LIMIT 20', 'ok'),
  entry(2, 'SELECT * FROM custmers', 'error'),
  entry(3, 'SELECT count(*) FROM orders', 'ok', { rowCount: 1 }),
];
