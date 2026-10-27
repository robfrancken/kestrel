import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { SpoolLine } from '#core/capture/php/line';
import { sweepSpool } from '#core/capture/spool';

// Capture and snapshot design §4.3 item 5 (with the #359 review's notes for 13.20d): the core takes each spool file
// aside, reads it a second later and deletes it. It lstats the site and spool folders as well as each file, never
// follows a link, takes and deletes only `^\d+\.ndjson$` files (and its own taken ones), reads one file at a time
// within a byte budget per sweep, and counts a cut line or an oversized file as dropped.

let base: string;
let site: string;
let spool: string;
const line = (n: number): string =>
  `\u001e${JSON.stringify({
    v: 1,
    requestId: `r_0191f0a0b1c27abc8def${String(n).padStart(12, '0')}`,
    shared: false,
    method: 'GET',
    path: `/p/${n}`,
    startedAt: '2026-10-28T09:00:00.000Z',
    ms: 1,
    memoryPeakBytes: 1,
    status: 200,
    route: null,
    queries: [],
    logs: [],
    exceptions: [],
    mail: [],
    jobs: [],
    truncated: { queries: false, logs: false, exceptions: false, mail: false, jobs: false },
  } satisfies SpoolLine)}\n`;

beforeEach(() => {
  base = mkdtempSync(path.join(tmpdir(), 'suite-spool-'));
  site = path.join(base, 'sites', 'site-1');
  spool = path.join(site, 'spool');
  mkdirSync(spool, { recursive: true });
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

describe('sweepSpool', () => {
  it('takes a spool file aside, reads it a second later, and deletes it', async () => {
    writeFileSync(path.join(spool, '4242.ndjson'), line(1) + line(2));

    const first = await sweepSpool(site, { now: 1_000 });
    expect(first.records).toEqual([]);
    expect(readdirSync(spool)).toEqual(['4242.ndjson.1000.taken']);
    expect((await sweepSpool(site, { now: 1_500 })).records).toEqual([]);

    const later = await sweepSpool(site, { now: 2_000 });
    expect(later.records.map((record) => record.path)).toEqual(['/p/1', '/p/2']);
    expect(readdirSync(spool)).toEqual([]);
  });

  it('touches nothing but its own names, and follows no link: a file, the spool folder or the site folder', async () => {
    const outside = path.join(base, 'outside');
    mkdirSync(outside);
    writeFileSync(path.join(outside, '1.ndjson'), line(9));
    for (const name of ['notes.txt', '12.ndjson.bak', 'x.ndjson'])
      writeFileSync(path.join(spool, name), line(3));
    symlinkSync(path.join(outside, '1.ndjson'), path.join(spool, '7.ndjson'));

    await sweepSpool(site, { now: 1_000 });
    const swept = await sweepSpool(site, { now: 3_000 });

    expect(swept.records).toEqual([]);
    expect(readdirSync(spool).sort()).toEqual(['12.ndjson.bak', '7.ndjson', 'notes.txt', 'x.ndjson']);
    expect(existsSync(path.join(outside, '1.ndjson'))).toBe(true);

    const linkedSite = path.join(base, 'sites', 'site-2');
    symlinkSync(outside, linkedSite);
    rmSync(path.join(outside, '1.ndjson'));
    mkdirSync(path.join(outside, 'spool'));
    writeFileSync(path.join(outside, 'spool', '1.ndjson'), line(9));
    await sweepSpool(linkedSite, { now: 1_000 });
    expect(await sweepSpool(linkedSite, { now: 3_000 })).toEqual({ records: [], dropped: 0 });
    expect(readdirSync(path.join(outside, 'spool'))).toEqual(['1.ndjson']);

    rmSync(spool, { recursive: true });
    symlinkSync(path.join(outside, 'spool'), spool);
    await sweepSpool(site, { now: 1_000 });
    expect(readdirSync(path.join(outside, 'spool'))).toEqual(['1.ndjson']);
  });

  it('reads one file at a time within a byte budget, and counts a cut line and an oversized file as dropped', async () => {
    writeFileSync(path.join(spool, '1.ndjson'), line(1).repeat(3));
    writeFileSync(path.join(spool, '2.ndjson'), line(2).repeat(3));
    writeFileSync(path.join(spool, '3.ndjson'), `${line(3)}\u001e{"v":1,"cut`);
    writeFileSync(path.join(spool, '4.ndjson'), 'x'.repeat(5_000));
    const options = { budgetBytes: line(1).length * 3, maxFileBytes: 4_000 };
    await sweepSpool(site, { now: 1_000, ...options });

    const reads = [];
    for (let now = 3_000; now < 8_000; now += 1_000) reads.push(await sweepSpool(site, { now, ...options }));

    expect(reads.map((read) => read.records.length)).toEqual([3, 3, 1, 0, 0]);
    expect(reads.reduce((sum, read) => sum + read.dropped, 0)).toBe(2);
    expect(readdirSync(spool)).toEqual([]);
  });

  it.skipIf(process.platform === 'win32')(
    'never hangs on a FIFO, and drops a first file over the budget unread',
    async () => {
      execFileSync('mkfifo', [path.join(spool, '9.ndjson.1000.taken')]);
      execFileSync('mkfifo', [path.join(spool, '8.ndjson')]);
      writeFileSync(path.join(spool, '1.ndjson'), line(1).repeat(10));

      await sweepSpool(site, { now: 1_000, budgetBytes: line(1).length * 5 });
      const read = await sweepSpool(site, { now: 3_000, budgetBytes: line(1).length * 5 });

      expect(read).toEqual({ records: [], dropped: 1 });
      expect(readdirSync(spool).sort()).toEqual(['8.ndjson', '9.ndjson.1000.taken']);
    },
  );
});
