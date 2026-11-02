import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { installFakeDriver } from '../../packages/core/test/external-drivers/fixtures/install-fake';
import { conformanceRun, readSummary, runConformance } from '../../scripts/driver-conformance.mjs';
import { fakeConformanceFile } from './fake';
import { CONFORMANCE_FILE, ConformanceFileSchema } from './fixture';

// The runner end to end (WP 5.1 PR 7, Step 4): `pnpm driver:conformance` against the fake installed as an external
// driver passes, with the runner's own checks and every group PR 2's memory run passes.

const dataDir = mkdtempSync(path.join(tmpdir(), 'suite-fake-install-'));
afterAll(() => rmSync(dataDir, { recursive: true, force: true }));

describe('pnpm driver:conformance on the fake driver', () => {
  it('writes a conformance file the schema accepts', () => {
    expect(ConformanceFileSchema.safeParse(fakeConformanceFile()).success).toBe(true);
  });

  it('passes', { timeout: 600_000 }, async () => {
    // The password reaches the driver only from SUITE_DRIVER_PASSWORD, through {env.password}.
    const { dir } = await installFakeDriver(dataDir, { args: ['--password=fake-secret'] });
    writeFileSync(path.join(dir, CONFORMANCE_FILE), JSON.stringify(fakeConformanceFile(), null, 2));
    const run = conformanceRun([dir], { ...process.env, SUITE_DRIVER_PASSWORD: 'fake-secret' });
    if (!('command' in run)) throw new Error(run.message);
    expect(await runConformance(run)).toBe(0);
    // The summary WP 5.2's registry keeps: the runner's three checks, and every group the memory run passes.
    const summary = readSummary(run);
    expect(summary).toMatchObject({
      driverId: 'fake-driver',
      version: '0.1.0',
      engine: 'fake',
      passed: true,
      runner: { passed: 3, failed: 0 },
      groups: {
        connect: { status: 'passed' },
        streaming: { status: 'passed' },
        bulkTables: { status: 'passed' },
        socketFactory: { status: 'skipped', reason: 'the fake opens no sockets' },
        fetch: { status: 'skipped', reason: 'protocol 1.0 has no fetch' },
      },
    });
  });
});
