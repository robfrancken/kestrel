import { describe, it } from 'vitest';

import { record } from './record';

// Records the Redshift fixtures from a real cluster (WP 5.6 PR 7), by hand only: it runs when SUITE_REDSHIFT_URL is
// set, which no automated check does. See record.ts for how to run it, and test/fixtures/redshift/README.md.

describe.runIf(process.env['SUITE_REDSHIFT_URL'])('recording the Redshift fixtures from a cluster', () => {
  it('records every catalog query, SHOW statement and plan', () => record(), 600_000);
});
