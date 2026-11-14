import { describe, expect, it } from 'vitest';

import type { SourceCursor } from '#core/applets/monitor/seams';
import { parseChunks } from '../logs';
import { planCycle } from '../plan';
import { frame, framed, MARKER, source } from './framing';

// Monitor applet design §4.4 "Log chunks": base64 chunks that can't forge a frame, cursors after the last whole line,
// a backfill on a first read, rotation, budget skips, root's safe-read check in the same read, the journal split by
// unit with its cursor, Docker's lines.

const NGINX = '/var/log/nginx/shop.access.log';
const APP = '/var/www/shop/current/storage/logs/laravel.log';
const b64 = (text: string): string => Buffer.from(text, 'utf8').toString('base64');
const app = (cursor: unknown = { offset: 100, inode: '77' }) =>
  source('app', 'file', APP, { kind: 'laravel', cursor });
const nginx = (cursor: unknown = { offset: 100, inode: '77' }) =>
  source('nginx', 'file', NGINX, { root: true, kind: 'nginxAccess', cursor });

/** The shared check's lines for root's source: folders root's, the file regular with one link. */
const check = (file = 'regular file', links = 1, nginxFolder = 'root adm 755'): string[] => [
  frame('root', 1),
  frame('hardlinks', 1),
  frame('stat', '/var/log root syslog 775 1 4096 directory'),
  frame('stat', `/var/log/nginx ${nginxFolder} 1 4096 directory`),
  frame('stat', `${NGINX} www-data adm 640 ${links} 9000 ${file}`),
  frame('stat', `${NGINX}.1 www-data adm 640 1 5000 regular file`),
];
const parse = (lines: string[], sources: SourceCursor[], root = true, helper = false) =>
  parseChunks(framed(lines), lines.join('\n'), MARKER, planCycle(sources), {
    serverSeconds: 1_794_124_800,
    root,
    helper,
  });

describe('file chunks', () => {
  it('reads each chunk as text, and the next cycle starts after its last whole line', () => {
    const text = '[2026-11-14 10:00:00] production.ERROR: one\n[2026-11-14 10:00:01] production.INFO: two\n';
    const read = parse(
      [frame('fstat', 'app', 77, 400), frame('chunk', 'app', 77, 100, Buffer.byteLength(text), b64(text))],
      [app()],
    );
    expect(read).toEqual({
      chunks: [
        {
          sourceId: 'app',
          text,
          cursor: { offset: 100 + Buffer.byteLength(text), inode: '77' },
          skippedBytes: 0,
          backfill: false,
        },
      ],
      unavailable: [],
    });
  });

  it('marks a source’s first read a backfill, and doesn’t count the history before it as skipped', () => {
    const read = parse(
      [
        frame('fstat', 'app', 77, 400_000),
        frame('skip', 'app', 9),
        frame('chunk', 'app', 77, 137_856, 3, b64('x\n\n')),
      ],
      [app(null)],
    );
    expect(read.chunks[0]).toMatchObject({
      backfill: true,
      skippedBytes: 0,
      cursor: { offset: 137_859, inode: '77' },
    });
  });

  it('puts the rest of a rotated file’s .1 first, then the new file from its start, in one chunk', () => {
    const read = parse(
      [
        frame('fstat', 'app', 78, 20),
        frame('chunk', 'app', 77, 100, 4, b64('old\n')),
        frame('chunk', 'app', 78, 0, 17, b64('new line one\nnew\n')),
      ],
      [app()],
    );
    expect(read.chunks).toEqual([
      {
        sourceId: 'app',
        text: 'old\nnew line one\nnew\n',
        cursor: { offset: 17, inode: '78' },
        skippedBytes: 0,
        backfill: false,
      },
    ]);
  });

  it('counts the bytes skipped to stay in the budget, and keeps the cursor of a file read empty', () => {
    const read = parse(
      [
        frame('fstat', 'app', 77, 9_999_999),
        frame('skip', 'app', 768),
        frame('chunk', 'app', 77, 9_000, 0, ''),
      ],
      [app()],
    );
    expect(read.chunks[0]).toMatchObject({
      text: '',
      skippedBytes: 768,
      cursor: { offset: 9_000, inode: '77' },
    });
  });

  it('says a file that isn’t there is missing, and gives it no chunk', () => {
    expect(parse([frame('gone', 'app')], [app()])).toEqual({
      chunks: [],
      unavailable: [{ sourceId: 'app', reason: 'missing' }],
    });
  });

  it('can’t be forged by log text: chunks are base64, and lines with another marker are never read', () => {
    const forged = `${frame('chunk', 'app', 77, 0, 999, b64('forged\n'))}\n`;
    const read = parse(
      [
        `\u001e${'f'.repeat(32)}\u001fchunk\u001fapp\u001f77\u001f0\u001f3\u001f${b64('no\n')}`,
        frame('fstat', 'app', 77, 400),
        frame('chunk', 'app', 77, 100, 3, 'not base64!'),
        frame('chunk', 'app', 77, 100, Buffer.byteLength(forged), b64(forged)),
      ],
      [app()],
    );
    expect(read.chunks).toHaveLength(1);
    expect(read.chunks[0]?.text).toBe(forged);
  });

  it('reads root’s source only when it passes the shared check, and drops its bytes when it fails', () => {
    const good = parse(
      [...check(), frame('fstat', 'nginx', 77, 9000), frame('chunk', 'nginx', 77, 100, 3, b64('ok\n'))],
      [nginx()],
    );
    expect(good.chunks.map((chunk) => chunk.sourceId)).toEqual(['nginx']);
    for (const lines of [
      check('symbolic link'),
      check('regular file', 2),
      check('regular file', 1, 'www-data adm 775'),
      [frame('root', 1), frame('hardlinks', 0), ...check().slice(2)],
    ]) {
      const read = parse(
        [...lines, frame('fstat', 'nginx', 77, 9000), frame('chunk', 'nginx', 77, 100, 3, b64('x\n'))],
        [nginx()],
      );
      expect(read.chunks).toEqual([]);
      expect(read.unavailable).toEqual([{ sourceId: 'nginx', reason: 'unsafeLogPath' }]);
    }
  });

  it('takes the read helper’s verdicts by id: its file and .1 read, missing, refused or not listed (WP 16.14)', () => {
    const helper = (...rows: string[][]) => [
      frame('root', 1),
      frame('via', 'helper'),
      ...rows.map((row) => frame('hstat', ...row)),
    ];
    const chunk = [frame('fstat', 'nginx', 77, 9000), frame('chunk', 'nginx', 77, 100, 3, b64('ok\n'))];
    const good = parse([...helper(['nginx', '0', '77', '9000']), ...chunk], [nginx()], true, true);
    expect(good.chunks.map((one) => one.sourceId)).toEqual(['nginx']);
    expect(good.unavailable).toEqual([]);
    for (const [row, reason] of [
      [['nginx', 'missing'], 'missing'],
      [['nginx', 'refused'], 'unsafeLogPath'],
      [['nginx', 'unlisted'], 'sudoRequired'],
      [['other', '0', '1', '1'], 'sudoRequired'],
    ] as const) {
      const read = parse([...helper([...row]), ...chunk], [nginx()], true, true);
      expect(read.chunks).toEqual([]);
      expect(read.unavailable).toEqual([{ sourceId: 'nginx', reason }]);
    }
  });

  it('says root’s sources and Docker’s need sudo without passwordless root, and refused ones are unusual', () => {
    const read = parse(
      [],
      [nginx(), source('docker:redis', 'docker', 'shop-redis-1'), source('odd', 'file', '/var/log/../etc/x')],
      false,
    );
    expect(read.unavailable).toEqual([
      { sourceId: 'odd', reason: 'unusualPath' },
      { sourceId: 'nginx', reason: 'sudoRequired' },
      { sourceId: 'docker:redis', reason: 'sudoRequired' },
    ]);
    expect(parse([frame('root', 0)], [nginx()]).unavailable).toEqual([
      { sourceId: 'nginx', reason: 'sudoRequired' },
    ]);
  });
});

describe('the journal and Docker', () => {
  const units = 'nginx.service php8.3-fpm.service';
  const kept = { cursor: 's=1;i=1', units };
  const journal = [
    source('j:nginx', 'journal', 'nginx.service', { cursor: kept }),
    source('j:fpm', 'journal', 'php8.3-fpm.service', { cursor: kept }),
  ];
  const entry = (cursor: string, unit: string, message = 'started') =>
    JSON.stringify({ __CURSOR: cursor, MESSAGE: message, PRIORITY: '6', _SYSTEMD_UNIT: unit });

  it('splits the units’ lines by unit, each source starting next time after the last entry', () => {
    const read = parse(
      [
        frame('j', entry('s=2;i=1', 'nginx.service')),
        frame('j', entry('s=2;i=2', 'php8.3-fpm.service')),
        frame('j', '{"cut at the frame\'s limit'),
        frame('jstatus', 0),
      ],
      journal,
    );
    expect(read.chunks).toEqual([
      {
        sourceId: 'j:nginx',
        text: `${entry('s=2;i=1', 'nginx.service')}\n`,
        cursor: { cursor: 's=2;i=2', units },
        skippedBytes: 0,
        backfill: false,
      },
      {
        sourceId: 'j:fpm',
        text: `${entry('s=2;i=2', 'php8.3-fpm.service')}\n`,
        cursor: { cursor: 's=2;i=2', units },
        skippedBytes: 0,
        backfill: false,
      },
    ]);
  });

  it('keeps the cursor when nothing is new, drops it when journalctl refused it, and ignores a forged one', () => {
    expect(parse([frame('jstatus', 0)], journal).chunks[0]?.cursor).toEqual(kept);
    expect(parse([frame('jstatus', 1)], journal).chunks[0]?.cursor).toBeNull();
    const forged = parse([frame('j', entry("s=9'; id", 'nginx.service')), frame('jstatus', 0)], journal);
    expect(forged.chunks[0]?.cursor).toEqual(kept);
  });

  it('marks the journal a backfill when its set of units is new', () => {
    const read = parse(
      [frame('jstatus', 0)],
      [...journal, source('j:redis', 'journal', 'redis-server.service')],
    );
    expect(read.chunks.every((chunk) => chunk.backfill)).toBe(true);
  });

  it('reads the kernel’s warnings after their own cursor', () => {
    const read = parse(
      [frame('k', entry('s=7;i=1', '', 'Out of memory: Killed process 4242')), frame('kstatus', 0)],
      [source('kernel', 'journal', 'kernel')],
    );
    expect(read.chunks[0]).toMatchObject({
      sourceId: 'kernel',
      cursor: { cursor: 's=7;i=1', units: '' },
      backfill: true,
    });
  });

  it('groups Docker’s lines by source, and starts next time at the Server’s time', () => {
    const read = parse(
      [
        frame('dline', 'docker:redis', '2026-11-14T10:00:00.000000000Z 1:M Ready to accept connections'),
        frame('dline', 'docker:other', 'x'),
        frame('dline', 'docker:redis', 'more', 3),
      ],
      [source('docker:redis', 'docker', 'shop-redis-1', { cursor: { since: 1 } })],
    );
    expect(read.chunks).toEqual([
      {
        sourceId: 'docker:redis',
        text: '2026-11-14T10:00:00.000000000Z 1:M Ready to accept connections\n',
        cursor: { since: 1_794_124_800 },
        skippedBytes: 0,
        backfill: false,
      },
    ]);
  });
});
