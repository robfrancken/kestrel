import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import type { EgressPurpose } from '@suite/contracts';
import { createEgressGate, memoryLedgerSink } from '@suite/egress';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { downloadVerified, InstallError } from '#core/util/install';
import { tempFolders } from '../../runtimes/managed/fixtures';

// The shared verified download (WP 5.2 PR 2, change 3): each of the source's hosts gets a one-off rule for this
// download. With `fetchOptions: { ownRulesOnly: true }` (drivers) every hop is admitted by those rules alone, so a
// redirect to a host only another owner allows is refused, while one between the download's own hosts is followed.
// Without fetchOptions (sites) the gate behaves as before. The managed-runtime install tests cover the rest.

const folders = tempFolders();
afterEach(() => {
  folders.cleanup();
  vi.unstubAllGlobals();
});

const BODY = Buffer.from('driver archive bytes');
const purpose: EgressPurpose = {
  applet: 'core',
  reason: 'download',
  source: { kind: 'download', jobId: 'job-1' },
};
const other: EgressPurpose = { applet: 'review', reason: 'codeHost', source: { kind: 'account', id: 'a1' } };

const source = {
  url: 'https://dl.example.test/driver.tar.gz',
  hosts: ['dl.example.test', 'cdn.example.test'],
  size: BODY.length,
  sha256: createHash('sha256').update(BODY).digest('hex'),
  label: 'csv-files 0.1.0',
};

/** Hosts answer from this table; `dl` redirects to `to`. */
function serve(to: string): void {
  vi.stubGlobal('fetch', (input: string | URL) => {
    const url = String(input);
    if (url.startsWith('https://dl.example.test/'))
      return Promise.resolve(new Response(null, { status: 302, headers: { location: to } }));
    return Promise.resolve(new Response(BODY, { status: 200 }));
  });
}

function download(fetchOptions?: { ownRulesOnly: boolean }) {
  const gate = createEgressGate({ sink: memoryLedgerSink() });
  // Another owner (a code-host account) allows a host the download doesn't name.
  gate.allow({ host: 'other.example.test', port: 443, protocol: 'https', purpose: other });
  const file = path.join(folders.make(), 'driver.tar.gz');
  const run = downloadVerified(source, file, {
    gate,
    installId: 'job-1',
    signal: new AbortController().signal,
    onProgress: () => undefined,
    purpose,
    ...(fetchOptions === undefined ? {} : { fetchOptions }),
  });
  return { run, file, gate };
}

describe('downloadVerified', () => {
  it('with ownRulesOnly, a redirect to a host only another owner allows is refused', async () => {
    serve('https://other.example.test/driver.tar.gz');
    const { run } = download({ ownRulesOnly: true });
    const error = await run.catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(InstallError);
    expect((error as InstallError).problem).toBe('network');
    expect((error as InstallError).message).toContain('csv-files 0.1.0');
  });

  it('with ownRulesOnly, a redirect between the download’s own hosts is followed', async () => {
    serve('https://cdn.example.test/driver.tar.gz');
    const { run, file, gate } = download({ ownRulesOnly: true });
    await run;
    expect(readFileSync(file)).toEqual(BODY);
    expect(
      gate
        .ledger()
        .map((row) => row.host)
        .sort(),
    ).toEqual(['cdn.example.test', 'dl.example.test']);
  });

  it('without fetchOptions, the gate behaves as it did for sites: another owner’s live rule admits the hop', async () => {
    serve('https://other.example.test/driver.tar.gz');
    const { run, file } = download();
    await run;
    expect(readFileSync(file)).toEqual(BODY);
  });
});
