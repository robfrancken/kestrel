import { appendFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { CoreEvents } from '@suite/contracts';
import type { OriginPort } from '@suite/rpc';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createSiteLogs, type SiteLogs } from '#core/applets/sites/logs';

// Local sites design §5.2 (SITES-4): one file per process under <dataDir>/sites/<siteId>/logs/, rotated past 5 MB to
// <process>.log.1, paged backwards through both, followed by the windows that ask, and cleared.

type LogEvent = CoreEvents['sites.log'];

const windowA: OriginPort = { id: 'a', windowId: 'a' };
const windowB: OriginPort = { id: 'b', windowId: 'b' };

let dataDir: string;
let sent: { origin: string; payload: LogEvent }[];
let logs: SiteLogs;
/** Runs after each event goes out: a process that keeps writing. */
let onSent: (() => void) | null = null;

const make = (rotateBytes?: number, eventGapMs = 0): SiteLogs =>
  createSiteLogs({
    dataDir,
    events: {
      toOrigin: (origin, _event, payload) => {
        sent.push({ origin: origin.id, payload: payload as LogEvent });
        onSent?.();
      },
    },
    pollMs: 60_000,
    eventGapMs,
    ...(rotateBytes === undefined ? {} : { rotateBytes }),
  });

beforeEach(() => {
  dataDir = mkdtempSync(path.join(tmpdir(), 'suite-sites-logs-'));
  sent = [];
  onSent = null;
  logs = make();
});

afterEach(() => {
  logs.close();
  rmSync(dataDir, { recursive: true, force: true });
});

/** What a child writes to its log. */
function write(text: string): void {
  mkdirSync(path.dirname(logs.pathOf('s1', 'web')), { recursive: true });
  appendFileSync(logs.pathOf('s1', 'web'), text);
}

describe('site logs', () => {
  it('keeps each process log under the data folder, readable by the user only', async () => {
    await logs.note('s1', 'web', '— started —');
    const file = logs.pathOf('s1', 'web');
    expect(file).toBe(path.join(dataDir, 'sites', 's1', 'logs', 'web.log'));
    if (process.platform !== 'win32') {
      expect(statSync(file).mode & 0o777).toBe(0o600);
      expect(statSync(path.dirname(file)).mode & 0o777).toBe(0o700);
    }
  });

  it('reads an empty page for a process that never ran', async () => {
    expect(await logs.read('s1', 'web', undefined, 500)).toEqual({
      lines: [],
      start: 0,
      end: 0,
      rotated: false,
    });
  });

  it('pages backwards with byte offsets, the line still being written last', async () => {
    await logs.note('s1', 'web', 'one');
    write('two\nthree\nfour\nfi');
    const last = await logs.read('s1', 'web', undefined, 2);
    expect(last).toEqual({
      lines: [
        { offset: 14, text: 'four' },
        { offset: 19, text: 'fi' },
      ],
      start: 14,
      end: 21,
      rotated: false,
    });
    const before = await logs.read('s1', 'web', last.start, 10);
    expect(before).toEqual({
      lines: [
        { offset: 0, text: 'one' },
        { offset: 4, text: 'two' },
        { offset: 8, text: 'three' },
      ],
      start: 0,
      end: 14,
      rotated: false,
    });
  });

  it('strips colour codes and carriage returns, and cuts lines over 8 KB', async () => {
    write('\u001b[32mGET /\u001b[0m 200\r\n' + 'x'.repeat(9000) + '\n');
    const { lines } = await logs.read('s1', 'web', undefined, 10);
    expect(lines[0]).toEqual({ offset: 0, text: 'GET / 200' });
    expect(lines[1]?.text).toHaveLength(8192);
  });

  it('cuts a long line of multi-byte characters at 8 KB in UTF-8, on a character boundary', async () => {
    write('é'.repeat(100_000) + '\n');
    const { lines } = await logs.read('s1', 'web', undefined, 10);
    expect(lines[0]?.text).toBe('é'.repeat(4096));
  });

  it('rotates while a window follows a process that writes faster than events go out', async () => {
    logs.close();
    logs = make(64 * 1024);
    logs.track('s1', 'web', true);
    await logs.follow('s1', 'web', windowA);
    const file = logs.pathOf('s1', 'web');
    const burst = `${'z'.repeat(1023)}\n`.repeat(128);
    let largest = 0;
    let bursts = 0;
    // Each event that goes out (at most 64 KB) finds 128 KB more written: the follower never catches up until it stops.
    onSent = () => {
      largest = Math.max(largest, statSync(file).size);
      if ((bursts += 1) <= 20) write(burst);
    };
    // Under the limit, so only a rotation inside the follow loop can keep the file small.
    write(`${'z'.repeat(1023)}\n`.repeat(32));
    await logs.poke('s1', 'web');
    expect(largest).toBeLessThanOrEqual(64 * 1024 + burst.length);
    expect(existsSync(`${file}.1`)).toBe(true);
    // The follower hears about the rotation with the next line.
    onSent = null;
    write('after\n');
    await logs.poke('s1', 'web');
    expect(sent.at(-1)?.payload).toMatchObject({ reset: true, lines: [{ text: 'after' }] });
  });

  it('rotates past the size limit and pages on through the rotated file', async () => {
    logs.close();
    logs = make(64);
    logs.track('s1', 'web', true);
    for (let i = 0; i < 10; i += 1) write(`line ${i}\n`);
    await logs.poke('s1', 'web');
    expect(statSync(logs.pathOf('s1', 'web')).size).toBe(0);
    expect(existsSync(`${logs.pathOf('s1', 'web')}.1`)).toBe(true);
    write('after\n');
    const page = await logs.read('s1', 'web', undefined, 3);
    expect(page.rotated).toBe(true);
    expect(page.lines.map((l) => l.text)).toEqual(['line 8', 'line 9', 'after']);
    expect(page.lines[2]?.offset).toBe(70);
    const older = await logs.read('s1', 'web', page.start, 100);
    expect(older.lines.map((l) => l.text)).toHaveLength(8);
    expect(older.start).toBe(0);
  });

  it('sends new lines only to the windows that follow, from the end they were given', async () => {
    write('old\n');
    expect(await logs.follow('s1', 'web', windowA)).toEqual({ end: 4 });
    write('new\nnewer\n');
    await logs.poke('s1', 'web');
    expect(sent).toEqual([
      {
        origin: 'a',
        payload: {
          siteId: 's1',
          process: 'web',
          lines: [
            { offset: 4, text: 'new' },
            { offset: 8, text: 'newer' },
          ],
          end: 14,
          reset: false,
        },
      },
    ]);
    logs.unfollow('s1', 'web', windowA);
    write('unseen\n');
    await logs.poke('s1', 'web');
    expect(sent).toHaveLength(1);
  });

  it('holds back a line until it ends, unless the process is gone', async () => {
    await logs.follow('s1', 'web', windowA);
    write('half');
    await logs.poke('s1', 'web');
    expect(sent).toEqual([]);
    write(' done\nnext');
    await logs.poke('s1', 'web');
    expect(sent.at(-1)?.payload.lines).toEqual([{ offset: 0, text: 'half done' }]);
    logs.track('s1', 'web', false);
    await logs.poke('s1', 'web', { flush: true });
    expect(sent.at(-1)?.payload.lines).toEqual([{ offset: 10, text: 'next' }]);
  });

  it('tells followers to start over after a rotation or a clear', async () => {
    logs.close();
    logs = make(32);
    logs.track('s1', 'web', true);
    await logs.follow('s1', 'web', windowA);
    write('a long enough line to rotate the log\n');
    await logs.poke('s1', 'web');
    write('fresh\n');
    await logs.poke('s1', 'web');
    expect(sent.at(-1)?.payload).toMatchObject({ reset: true, lines: [{ text: 'fresh' }] });

    await logs.clear('s1', 'web');
    expect(sent.at(-1)?.payload).toEqual({ siteId: 's1', process: 'web', lines: [], end: 0, reset: true });
    expect(await logs.read('s1', 'web', undefined, 10)).toEqual({
      lines: [],
      start: 0,
      end: 0,
      rotated: false,
    });
  });

  it('splits a burst into events of at most 64 KB', async () => {
    await logs.follow('s1', 'web', windowA);
    const line = 'y'.repeat(1023);
    write(`${line}\n`.repeat(200));
    await logs.poke('s1', 'web');
    const bytes = sent.map((s) => s.payload.lines.reduce((sum, l) => sum + l.text.length, 0));
    expect(bytes.every((b) => b <= 64 * 1024)).toBe(true);
    expect(sent.flatMap((s) => s.payload.lines)).toHaveLength(200);
  });

  it("ends a window's follows when it goes away", async () => {
    await logs.follow('s1', 'web', windowA);
    await logs.follow('s1', 'web', windowB);
    logs.releaseOrigin(windowA);
    write('hello\n');
    await logs.poke('s1', 'web');
    expect(sent.map((s) => s.origin)).toEqual(['b']);
  });

  it("forgets a removed site's logs", async () => {
    writeFileSync(path.join(dataDir, 'keep'), '');
    await logs.note('s1', 'web', 'x');
    await logs.removeSite('s1');
    expect(existsSync(path.join(dataDir, 'sites', 's1'))).toBe(false);
    expect(existsSync(path.join(dataDir, 'keep'))).toBe(true);
  });
});
