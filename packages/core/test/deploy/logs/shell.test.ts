import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { DEPLOY_LOG_LINE_MAX_BYTES, type DeployLogLine } from '@suite/contracts';
import { afterAll, describe, expect, it } from 'vitest';

import { DEPLOY_ROOT_LOGS } from '#core/applets/deploy/changes/script';
import { checkSources, readSource, startFollow } from '#core/servers/logs/server';
import { logSources } from '#core/applets/deploy/logs/sources';
import { LOCAL_ENV, localSession } from '../local-shell';

// Deploy Phase 4 plan §3.2 (review focus 2 and 3) with this machine's shell, awk, tail and cut standing in for the
// Server's: the app's log read and followed as the login, its `.env` values masked before a byte leaves the "Server",
// a line cut long before it could sit whole in awk, and the window's first, half line left out.

const root = mkdtempSync(join(tmpdir(), 'deploy-logs-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

/**
 * coreutils' timeout and stdbuf, which macOS lacks. The timeout runs its command as it is; BSD cut holds its output to
 * a pipe until it ends, so `stdbuf -oL cut -b 1-N` becomes awk cutting each line as it comes.
 */
function shims(): string {
  const dir = join(root, 'bin');
  mkdirSync(dir, { recursive: true });
  if (spawnSync('timeout', ['1', 'true']).status !== 0)
    writeFileSync(join(dir, 'timeout'), '#!/bin/sh\nshift\nexec "$@"\n', { mode: 0o755 });
  if (spawnSync('stdbuf', ['-oL', 'true']).status !== 0)
    writeFileSync(
      join(dir, 'stdbuf'),
      '#!/bin/sh\nshift\n[ "$1" = cut ] && exec awk -v n="${3#1-}" \'{ print substr($0, 1, n); fflush() }\'\nexec "$@"\n',
      { mode: 0o755 },
    );
  return dir;
}

const path = join(root, 'app');
const logs = join(path, 'current', 'storage', 'logs');
const envFile = join(path, 'shared', '.env');
mkdirSync(logs, { recursive: true });
mkdirSync(join(path, 'shared'), { recursive: true });
const SECRET = 'db-pa55word-value';
writeFileSync(envFile, `APP_NAME=Shop\nDB_PASSWORD=${SECRET}\n`);

const session = localSession({ ...LOCAL_ENV, PATH: `${shims()}:${LOCAL_ENV.PATH}` });
const sources = logSources({
  settings: { path, workers: [] },
  recipe: { strategy: 'releases', php: null },
} as never);

/** A login that is root, as `id -u` says (#405's review, item 2). */
function rootShim(): string {
  const dir = join(root, 'as-root');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'id'), '#!/bin/sh\n[ "$1" = -u ] && { echo 0; exit 0; }\nexec /usr/bin/id "$@"\n', {
    mode: 0o755,
  });
  return dir;
}

async function app(on = session) {
  const [checked] = await checkSources(on, { sources, rootLogs: DEPLOY_ROOT_LOGS });
  if (!checked || checked.id !== 'app') throw new Error('no app source');
  return checked;
}

describe.runIf(process.platform !== 'win32')('the app’s log, read and followed as the login', () => {
  it('masks the .env’s secrets on the Server, then cuts a long line and strips control characters', async () => {
    writeFileSync(
      join(logs, 'laravel.log'),
      [
        `[2026-10-28 09:00:00] production.ERROR: could not connect with ${SECRET} to the database`,
        `\x1b[31m${'z'.repeat(100_000)}\x1b[0m`,
        '[2026-10-28 09:00:02] production.INFO: done',
        '',
      ].join('\n'),
    );
    const source = await app();
    expect(source).toMatchObject({ available: true, path: join(logs, 'laravel.log') });
    const read = await readSource(session, { source, envFile, rootLogs: DEPLOY_ROOT_LOGS });
    expect(read.atStart).toBe(true);
    expect(read.from).toBe(0);
    expect(read.lines).toHaveLength(3);
    expect(read.lines[0]?.text).toBe(
      '[2026-10-28 09:00:00] production.ERROR: could not connect with **** to the database',
    );
    expect(read.lines[1]).toMatchObject({ cut: true });
    expect(read.lines[1]?.text.startsWith('zzz')).toBe(true);
    expect(Buffer.byteLength(read.lines[1]!.text)).toBeLessThanOrEqual(DEPLOY_LOG_LINE_MAX_BYTES);
    expect(read.lines[2]).toEqual({
      text: '[2026-10-28 09:00:02] production.INFO: done',
      cut: false,
      at: '2026-10-28T09:00:02.000Z',
    });
    expect(JSON.stringify(read)).not.toContain(SECRET);
  });

  it('reads the last 256 KiB, leaving out the line cut in half, and pages back from where it starts', async () => {
    // 200 bytes a line: 256 KiB starts inside line 689.
    const line = (n: number) => `line ${String(n).padStart(6, '0')} ${'.'.repeat(187)}`;
    writeFileSync(
      join(logs, 'laravel.log'),
      `${Array.from({ length: 2000 }, (_, n) => line(n)).join('\n')}\n`,
    );
    const source = await app();
    const last = await readSource(session, { source, envFile, rootLogs: DEPLOY_ROOT_LOGS });
    expect(last.lines).toHaveLength(1310);
    expect(last.lines[0]?.text).toBe(line(690));
    expect(last.lines.at(-1)?.text).toBe(line(1999));
    expect(last).toMatchObject({ from: 690 * 200, atStart: false });
    const older = await readSource(session, {
      source,
      envFile,
      rootLogs: DEPLOY_ROOT_LOGS,
      before: last.from,
    });
    expect(older.lines).toHaveLength(690);
    expect(older.lines[0]?.text).toBe(line(0));
    expect(older.lines.at(-1)?.text).toBe(line(689));
    expect(older).toMatchObject({ from: 0, atStart: true });
  });

  it('sends whole lines only: a chosen before inside a secret shows no part of it', async () => {
    // #405's review, item 1: a window that ends inside a line leaves that line out.
    const start = 'first line\n[2026-10-28 09:00:01] production.ERROR: pass ';
    writeFileSync(join(logs, 'laravel.log'), `${start}${SECRET} rejected\nlast line\n`);
    const inside = Buffer.byteLength(`${start}${SECRET.slice(0, 8)}`);
    const read = await readSource(session, {
      source: await app(),
      envFile,
      rootLogs: DEPLOY_ROOT_LOGS,
      before: inside,
    });
    expect(read.lines.map((line: DeployLogLine) => line.text)).toEqual(['first line']);
    expect(read).toMatchObject({ from: 0, atStart: true });
    expect(JSON.stringify(read)).not.toContain(SECRET.slice(0, 8));

    // A window wholly inside one line sends nothing of it, and pages back from where it starts.
    const long = `${'.'.repeat(300_000)} pass `;
    writeFileSync(join(logs, 'laravel.log'), `${long}${SECRET} rejected\n`);
    const at = Buffer.byteLength(`${long}${SECRET.slice(0, 8)}`);
    const within = await readSource(session, {
      source: await app(),
      envFile,
      rootLogs: DEPLOY_ROOT_LOGS,
      before: at,
    });
    expect(within.lines).toEqual([]);
    expect(within.from).toBeLessThan(at);
    expect(JSON.stringify(within)).not.toContain(SECRET.slice(0, 8));
  });

  it('keeps a last line still being written when the window reaches the file’s end', async () => {
    writeFileSync(join(logs, 'laravel.log'), 'done\nhalf written');
    const read = await readSource(session, { source: await app(), envFile, rootLogs: DEPLOY_ROOT_LOGS });
    expect(read.lines.map((line: DeployLogLine) => line.text)).toEqual(['done', 'half written']);
  });

  it('marks the app log unsafeLogPath for a root login, and never reads it as root', async () => {
    // The app's user could point laravel.log at /etc/shadow (#405's review, item 2).
    writeFileSync(join(logs, 'laravel.log'), 'line\n');
    const asRoot = localSession({ ...LOCAL_ENV, PATH: `${rootShim()}:${shims()}:${LOCAL_ENV.PATH}` });
    const checked = await app(asRoot);
    expect(checked).toMatchObject({ id: 'app', available: false, reason: 'unsafeLogPath' });
    // A read the check let through, as a root login: refused on the Server.
    await expect(
      readSource(asRoot, { source: await app(), envFile, rootLogs: DEPLOY_ROOT_LOGS }),
    ).rejects.toMatchObject({
      code: 'TOOL_FAILED',
    });
  });

  it('keeps the newest 2,000 lines of a window', async () => {
    const line = (n: number) => `l${String(n).padStart(4, '0')}`;
    writeFileSync(
      join(logs, 'laravel.log'),
      `${Array.from({ length: 3000 }, (_, n) => line(n)).join('\n')}\n`,
    );
    const read = await readSource(session, { source: await app(), envFile, rootLogs: DEPLOY_ROOT_LOGS });
    expect(read.lines).toHaveLength(2000);
    expect(read.lines[0]?.text).toBe(line(1000));
    expect(read).toMatchObject({ from: 1000 * 6, atStart: false });
  });

  it('follows new lines, masked, and stops on the Server when the core ends it', async () => {
    const file = join(logs, 'laravel.log');
    writeFileSync(file, 'old line\n');
    const source = await app();
    const process = await startFollow(session, { source, envFile, rootLogs: DEPLOY_ROOT_LOGS });
    const chunks: string[] = [];
    process.stdout.on('data', (chunk: Buffer) => chunks.push(chunk.toString('utf8')));
    process.stderr.resume();
    // tail may take a moment to start on a loaded machine: append until a line comes through, for 10 s at most.
    for (let n = 0; n < 40 && !chunks.join('').includes('****'); n++) {
      appendFileSync(file, `new line with ${SECRET}\n`);
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    process.stdin.end();
    const exited = await Promise.race([
      process.exited.then(() => 'exited'),
      new Promise((resolve) => setTimeout(() => resolve('still running'), 5000)),
    ]);
    expect(exited).toBe('exited');
    const out = chunks.join('');
    expect(out).toContain('new line with ****');
    expect(out).not.toContain('old line');
    expect(out).not.toContain(SECRET);
  });

  it('chooses the newest of laravel.log and the daily files', async () => {
    const single = join(logs, 'laravel.log');
    const daily = join(logs, 'laravel-2026-10-28.log');
    writeFileSync(single, 'single\n');
    writeFileSync(daily, 'daily\n');
    utimesSync(single, new Date(Date.now() - 60_000), new Date(Date.now() - 60_000));
    const source = await app();
    expect(source.path).toBe(daily);
    const read = await readSource(session, { source, envFile, rootLogs: DEPLOY_ROOT_LOGS });
    expect(read.lines.map((l: DeployLogLine) => l.text)).toEqual(['daily']);
  });

  it('says missing when the app has written no log', async () => {
    rmSync(logs, { recursive: true, force: true });
    expect(await app()).toMatchObject({ available: false, reason: 'missing' });
    mkdirSync(logs, { recursive: true });
  });
});
