import { CAPTURE_REDACTED, type RowsDiff } from '@suite/contracts';

// Capture and snapshot design §14: the step diff a review finding opens (database.openSnapshotDiff), seeded so the
// diff view has something to show before review 14.14 makes real ones. Secret columns read as redacted.

export const MOCK_DIFF_ID = '0192f3a4-7b2c-4d4e-9f90-00000000d1ff';

export const MOCK_DIFF: RowsDiff = {
  id: MOCK_DIFF_ID,
  tables: [
    {
      name: 'refunds',
      inserted: [{ id: 88, order_id: 1042, amount: { $t: 'decimal', v: '10.00' }, status: 'pending' }],
      updated: [],
      deleted: [],
      omitted: 0,
      keyless: false,
    },
    {
      name: 'orders',
      inserted: [],
      updated: [{ key: { id: 1042 }, changes: { status: { from: 'paid', to: 'refund_pending' } } }],
      deleted: [],
      omitted: 0,
      keyless: false,
    },
    {
      name: 'users',
      inserted: [],
      updated: [
        { key: { id: 7 }, changes: { remember_token: { from: CAPTURE_REDACTED, to: CAPTURE_REDACTED } } },
      ],
      deleted: [],
      omitted: 0,
      keyless: false,
    },
    { name: 'audit_log', inserted: [], updated: [], deleted: [], omitted: 2, keyless: true },
  ],
  omittedTables: 0,
};
