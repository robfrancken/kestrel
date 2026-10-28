import { describe, it } from 'vitest';

import { record, shouldRecord } from './record';

// Records the Redshift fixtures from a real cluster (WP 5.6 PR 7), by hand only: it runs with SUITE_REDSHIFT_RECORD=1
// and SUITE_REDSHIFT_URL, never under CI (shouldRecord). See record.ts for how to run it, and
// test/fixtures/redshift/README.md.

describe.runIf(shouldRecord(process.env))('recording the Redshift fixtures from a cluster', () => {
  it('records every catalog query, SHOW statement and plan', () => record(), 600_000);
});
