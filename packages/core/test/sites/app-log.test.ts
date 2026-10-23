import { execFileSync } from 'node:child_process';
import {
  appendFileSync,
  closeSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  realpathSync,
  rmSync,
  symlinkSync,
  truncateSync,
  utimesSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import type { BigIntStats } from 'node:fs';
import path from 'node:path';

import { SITE_LOG_PAGE_BYTES, type CoreEvents } from '@suite/contracts';
import type { OriginPort } from '@suite/rpc';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { laravelLog, logIdentity } from '#core/applets/sites/app-log';
import { createSiteLogs, type SiteLogs } from '#core/applets/sites/logs';

// Local sites design §10.4 (SITES-13): the Laravel log beside the processes' logs. It is the project's file, so it is
// only read: the newest of storage/logs/laravel.log and the daily channel's file, opened without following a link,
// regular files only, in a storage/logs that really is the site's. Following starts at the end and starts over when
// the file rotates; a page is capped as the processes' pages are, whatever the file's size.

type LogEvent = CoreEvents['sites.log'];

const posix = process.platform !== 'win32';
const window: OriginPort = { id: 'a', windowId: 'a' };
const GB = 1024 * 1024 * 1024;

let dirs: string[];
let sent: LogEvent[];
let logs: SiteLogs;
let root: string;

const temp = (prefix: string) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), prefix)));
  dirs.push(dir);
  return dir;
};

const logsDir = () => path.join(root, 'storage', 'logs');
const logFile = (name = 'laravel.log') => path.join(logsDir(), name);

beforeEach(() => {
  dirs = [];
  sent = [];
  root = temp('suite-app-log-site-');
  mkdirSync(logsDir(), { recursive: true });
  logs = createSiteLogs({
    dataDir: temp('suite-app-log-data-'),
    events: { toOrigin: (_origin, _event, payload) => void sent.push(payload as LogEvent) },
    pollMs: 60_000,
    eventGapMs: 0,
  });
  logs.external('s1', 'app', laravelLog(root));
});

afterEach(() => {
  logs.close();
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

const texts = () => sent.flatMap((event) => event.lines.map((line) => line.text));

/** Resolves with `promise`, or rejects when it takes longer than `ms`: nothing here may wait on a writer. */
function quickly<T>(promise: Promise<T>, ms = 2000): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_resolve, reject) => setTimeout(() => reject(new Error('blocked')), ms)),
  ]);
}

describe('the Laravel log', () => {
  it('reads laravel.log, and follows it from its end', async () => {
    const booted = '[2026-10-23 09:00:00] local.INFO: booted\n';
    const boom = '[2026-10-23 09:00:01] local.ERROR: boom\n';
    writeFileSync(logFile(), booted);
    expect((await logs.read('s1', 'app', undefined, 500)).lines.map((line) => line.text)).toEqual([
      booted.trim(),
    ]);
    const { end } = await logs.follow('s1', 'app', window);
    expect(end).toBe(booted.length);
    appendFileSync(logFile(), boom);
    await logs.poke('s1', 'app');
    expect(texts()).toEqual([boom.trim()]);
    expect(sent.at(-1)).toMatchObject({ reset: false, end: booted.length + boom.length });
  });

  it('switches to the daily channel’s newer file, from its top, and says reset', async () => {
    writeFileSync(logFile(), 'old line\n');
    const past = new Date('2026-10-22T10:00:00Z');
    utimesSync(logFile(), past, past);
    await logs.follow('s1', 'app', window);
    writeFileSync(logFile('laravel-2026-10-23.log'), 'today one\ntoday two\n');
    await logs.poke('s1', 'app');
    expect(texts()).toEqual(['today one', 'today two']);
    expect(sent[0]).toMatchObject({ reset: true, end: 20 });
    expect((await logs.read('s1', 'app', undefined, 500)).lines.map((line) => line.text)).toEqual([
      'today one',
      'today two',
    ]);
  });

  it('starts over when the file is truncated', async () => {
    writeFileSync(logFile(), 'one\ntwo\n');
    await logs.follow('s1', 'app', window);
    truncateSync(logFile(), 0);
    appendFileSync(logFile(), 'fresh\n');
    await logs.poke('s1', 'app');
    expect(sent).toEqual([expect.objectContaining({ reset: true, lines: [{ offset: 0, text: 'fresh' }] })]);
  });

  it('starts over when the file is replaced by another one', async () => {
    writeFileSync(logFile(), 'first file, quite a long line\n');
    await logs.follow('s1', 'app', window);
    rmSync(logFile());
    writeFileSync(logFile(), 'second file, longer than the first one was\n');
    await logs.poke('s1', 'app');
    expect(sent).toEqual([
      expect.objectContaining({
        reset: true,
        lines: [{ offset: 0, text: 'second file, longer than the first one was' }],
      }),
    ]);
  });

  it.skipIf(!posix)('never reads a laravel.log that links to a file outside', async () => {
    const outside = temp('suite-app-log-outside-');
    writeFileSync(path.join(outside, 'id_ed25519'), 'PRIVATE KEY\n');
    symlinkSync(path.join(outside, 'id_ed25519'), logFile());
    expect(await quickly(logs.read('s1', 'app', undefined, 500))).toMatchObject({ lines: [], end: 0 });
    expect(await quickly(logs.follow('s1', 'app', window))).toEqual({ end: 0 });
    appendFileSync(path.join(outside, 'id_ed25519'), 'MORE KEY\n');
    await quickly(logs.poke('s1', 'app'));
    expect(texts()).toEqual([]);
  });

  it.skipIf(!posix)('never reads a storage/logs that links out of the site folder', async () => {
    const outside = temp('suite-app-log-outside-');
    writeFileSync(path.join(outside, 'laravel.log'), 'SECRET\n');
    rmSync(logsDir(), { recursive: true });
    symlinkSync(outside, logsDir());
    expect(await quickly(logs.read('s1', 'app', undefined, 500))).toMatchObject({ lines: [], end: 0 });
    await quickly(logs.follow('s1', 'app', window));
    appendFileSync(path.join(outside, 'laravel.log'), 'MORE SECRET\n');
    await quickly(logs.poke('s1', 'app'));
    expect(texts()).toEqual([]);
  });

  it.skipIf(!posix)('never waits on a laravel.log that is a FIFO', async () => {
    execFileSync('mkfifo', [logFile()]);
    expect(await quickly(logs.read('s1', 'app', undefined, 500))).toMatchObject({ lines: [], end: 0 });
    expect(await quickly(logs.follow('s1', 'app', window))).toEqual({ end: 0 });
    await quickly(logs.poke('s1', 'app'));
    expect(sent).toEqual([]);
  });

  it('reads one page of a 3 GB file, and follows it from its end', async () => {
    writeFileSync(logFile(), '');
    truncateSync(logFile(), 3 * GB);
    const handle = openSync(logFile(), 'r+');
    writeSync(handle, Buffer.from('\nlast line\n'), 0, 11, 3 * GB);
    closeSync(handle);
    const size = 3 * GB + 11;

    const page = await quickly(logs.read('s1', 'app', undefined, 2000));
    expect(page.end).toBe(size);
    expect(page.start).toBeGreaterThanOrEqual(size - SITE_LOG_PAGE_BYTES);
    expect(page.lines.at(-1)).toEqual({ offset: size - 10, text: 'last line' });

    expect(await quickly(logs.follow('s1', 'app', window))).toEqual({ end: size });
    appendFileSync(logFile(), 'after\n');
    await quickly(logs.poke('s1', 'app'));
    expect(texts()).toEqual(['after']);
  });

  it('is empty for a site whose app has logged nothing', async () => {
    rmSync(path.join(root, 'storage'), { recursive: true });
    expect(await logs.read('s1', 'app', undefined, 500)).toEqual({
      lines: [],
      start: 0,
      end: 0,
      rotated: false,
    });
    expect(await logs.follow('s1', 'app', window)).toEqual({ end: 0 });
  });
});

describe('the log’s identity', () => {
  const stats = (dev: bigint, ino: bigint, birthtimeNs: bigint) => ({ dev, ino, birthtimeNs }) as BigIntStats;

  it('is the file’s device, inode and birth time', () => {
    expect(logIdentity(stats(5n, 42n, 9n))).toBe('5:42:9');
    expect(logIdentity(stats(5n, 42n, 9n))).not.toBe(logIdentity(stats(5n, 43n, 9n)));
  });

  it('falls back to the device and birth time where the file system has no inode numbers (FAT, some shares)', () => {
    expect(logIdentity(stats(5n, 0n, 9n))).toBe('5:0:9');
    expect(logIdentity(stats(5n, 0n, 9n))).not.toBe(logIdentity(stats(5n, 0n, 10n)));
    expect(logIdentity(stats(5n, 0n, 9n))).not.toBe(logIdentity(stats(6n, 0n, 9n)));
  });
});
