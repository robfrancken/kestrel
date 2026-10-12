import { expect } from 'vitest';

import { contract } from './_harness';

// jobs.* (spec 02 §5.19). Owner: WP 2.5. Cases that start a job live in transfer.contract.ts.

contract('jobs', ({ test }) => {
  test('lists no jobs on a fresh instance', async ({ core }) => {
    expect(await core.jobs.list()).toEqual([]);
  });

  test('answers NOT_FOUND when cancelling an unknown job', async ({ core }) => {
    await expect(core.jobs.cancel({ jobId: 'no-such-job' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});
