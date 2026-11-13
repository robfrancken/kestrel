import { describe, expect, it } from 'vitest';

import { parseDocker, parseFiles, parseJournals } from '../logs';
import type { SourceCursor } from '../types';
import { frame, framed, MARKER } from './framing';

// Monitor applet design §4.4 "Log chunks": base64 chunks that can't forge a frame, offsets after the last whole line,
// rotation and truncation, budget skips, root's safe-read check in the same read, journal cursors.

type FileCursor = Extract<SourceCursor, { origin: 'file' }>;
const NGINX = '/var/log/nginx/shop.access.log';
const APP = '/var/www/shop/current/storage/logs/laravel.log';
const b64 = (text: string): string => Buffer.from(text, 'utf8').toString('base64');
const source = (extra: Partial<FileCursor> = {}): FileCursor => ({
  id: 'app',
  origin: 'file',
  kind: 'laravel',
  path: APP,
  root: false,
  envFile: '/var/www/shop/shared/.env',
  offset: 100,
  inode: '77',
  safe: false,
  ...extra,
});
const nginx = (extra: Partial<FileCursor> = {}): FileCursor =>
  source({ id: 'nginx', kind: 'nginxAccess', path: NGINX, root: true, envFile: null, safe: true, ...extra });

/** The shared check's lines for root's source: folders root's, the file regular with one link. */
const check = (file = 'regular file', links = 1, nginxFolder = 'root adm 755'): string[] => [
  frame('root', 1),
  frame('hardlinks', 1),
  frame('stat', '/var/log root syslog 775 1 4096 directory'),
  frame('stat', `/var/log/nginx ${nginxFolder} 1 4096 directory`),
  frame('stat', `${NGINX} www-data adm 640 ${links} 9000 ${file}`),
  frame('stat', `${NGINX}.1 www-data adm 640 1 5000 regular file`),
];
const parse = (lines: string[], sources: FileCursor[]) => {
  const output = lines.join('\n');
  return parseFiles(framed(lines), output, MARKER, sources);
};

describe('file chunks', () => {
  it('reads each chunk as text from its start, and the next cycle starts after its last whole line', () => {
    const text = '[2026-11-14 10:00:00] production.ERROR: one\n[2026-11-14 10:00:01] production.INFO: two\n';
    const read = parse(
      [frame('fstat', 'app', 77, 400), frame('chunk', 'app', 77, 100, Buffer.byteLength(text), b64(text))],
      [source()],
    );
    expect(read.files).toEqual([
      {
        id: 'app',
        text,
        start: 100,
        inode: '77',
        offset: 100 + Buffer.byteLength(text),
        skippedBytes: 0,
        gap: null,
        rotated: false,
      },
    ]);
    expect(read.unavailable).toEqual([]);
  });

  it('reads the rest of a rotated file’s .1 first, then the new file from its start', () => {
    const read = parse(
      [
        frame('fstat', 'app', 78, 20),
        frame('chunk', 'app', 77, 100, 5, b64('old\n')),
        frame('chunk', 'app', 78, 0, 20, b64('new line one\nnew\n')),
      ],
      [source()],
    );
    expect(read.files.map((f) => [f.inode, f.start, f.offset, f.rotated])).toEqual([
      ['77', 100, 105, true],
      ['78', 0, 20, false],
    ]);
  });

  it('records a rotation with no .1 to finish, a truncation, and the bytes skipped to stay in the budget', () => {
    const read = parse(
      [
        frame('fstat', 'app', 78, 20),
        frame('gap', 'app', 'rotated'),
        frame('skip', 'app', 768),
        frame('chunk', 'app', 78, 0, 0, ''),
      ],
      [source()],
    );
    expect(read.files[0]).toMatchObject({ gap: 'rotated', skippedBytes: 768, offset: 0, text: '' });
    expect(
      parse(
        [frame('gap', 'app', 'truncated'), frame('fstat', 'app', 77, 3), frame('chunk', 'app', 77, 0, 0, '')],
        [source()],
      ).files[0]?.gap,
    ).toBe('truncated');
  });

  it('says a file that isn’t there is missing, and its cursor stays', () => {
    const read = parse([frame('gone', 'app')], [source()]);
    expect(read).toEqual({ files: [], unavailable: [{ id: 'app', reason: 'missing' }], safe: [] });
  });

  it('can’t be forged by log text: chunks are base64, and lines with another marker are never read', () => {
    const forged = `${frame('chunk', 'app', 77, 0, 999, b64('forged\n'))}\n`;
    const read = parse(
      [
        `\u001e${'f'.repeat(32)}\u001fchunk\u001fapp\u001f77\u001f0\u001f3\u001f${b64('no\n')}`,
        frame('fstat', 'app', 77, 400),
        frame('chunk', 'app', 77, 100, Buffer.byteLength(forged), b64(forged)),
        frame('chunk', 'app', 77, 100, 3, 'not base64!'),
      ],
      [source()],
    );
    expect(read.files).toHaveLength(1);
    expect(read.files[0]?.text).toBe(forged);
  });

  it('reads root’s source only when it passes the shared check, and drops its bytes when this cycle’s fails', () => {
    const good = parse(
      [...check(), frame('fstat', 'nginx', 77, 9000), frame('chunk', 'nginx', 77, 100, 4, b64('ok\n\n'))],
      [nginx()],
    );
    expect(good.files.map((f) => f.id)).toEqual(['nginx']);
    expect(good.safe).toEqual(['nginx']);

    for (const lines of [
      check('symbolic link'),
      check('regular file', 2),
      check('regular file', 1, 'www-data adm 775'),
      [frame('root', 1), frame('hardlinks', 0), ...check().slice(2)],
    ]) {
      const read = parse(
        [...lines, frame('fstat', 'nginx', 77, 9000), frame('chunk', 'nginx', 77, 100, 4, b64('x\n'))],
        [nginx()],
      );
      expect(read.files).toEqual([]);
      expect(read.unavailable).toEqual([{ id: 'nginx', reason: 'unsafeLogPath' }]);
      expect(read.safe).toEqual([]);
    }
  });

  it('says root’s sources need sudo when the login has none', () => {
    expect(parse([frame('root', 0)], [nginx()]).unavailable).toEqual([
      { id: 'nginx', reason: 'sudoRequired' },
    ]);
    expect(parse([], [nginx()]).unavailable).toEqual([{ id: 'nginx', reason: 'sudoRequired' }]);
  });
});

describe('the journal and Docker', () => {
  const journal: SourceCursor = {
    id: 'journal',
    origin: 'journal',
    kind: 'journal',
    kernel: false,
    cursor: 's=1;i=1',
    units: 'nginx.service',
  };
  const kernel: SourceCursor = {
    id: 'kernel',
    origin: 'journal',
    kind: 'journal',
    kernel: true,
    cursor: null,
    units: '',
  };
  const entry = (cursor: string, message = 'started') =>
    JSON.stringify({ __CURSOR: cursor, MESSAGE: message, PRIORITY: '6', _SYSTEMD_UNIT: 'nginx.service' });

  it('starts next time after the last entry’s cursor, with the unit set the Server used', () => {
    const read = parseJournals(
      framed([
        frame('junits', 'nginx.service php8.3-fpm.service'),
        frame('j', entry('s=2;i=1')),
        frame('j', entry('s=2;i=2')),
        frame('j', '{"cut at the frame\'s limit'),
        frame('jstatus', 0),
        frame('k', entry('s=9;i=1', 'Out of memory')),
        frame('kstatus', 0),
      ]),
      [journal, kernel],
    );
    expect(read.journal).toMatchObject({
      cursor: 's=2;i=2',
      units: 'nginx.service php8.3-fpm.service',
      reset: false,
    });
    expect(read.journal?.lines).toHaveLength(3);
    expect(read.kernelJournal).toMatchObject({ cursor: 's=9;i=1', reset: false });
  });

  it('keeps the cursor when nothing is new, and drops it when journalctl refused it', () => {
    const quiet = parseJournals(framed([frame('junits', 'nginx.service'), frame('jstatus', 0)]), [journal]);
    expect(quiet.journal).toMatchObject({ cursor: 's=1;i=1', lines: [], reset: false });
    const refused = parseJournals(framed([frame('junits', 'nginx.service'), frame('jstatus', 1)]), [journal]);
    expect(refused.journal).toMatchObject({ cursor: null, reset: true });
    const forged = parseJournals(
      framed([frame('junits', 'nginx.service'), frame('j', entry("s=1'; id")), frame('jstatus', 0)]),
      [journal],
    );
    expect(forged.journal?.cursor).toBe('s=1;i=1');
  });

  it('groups Docker’s lines by the source that asked for them', () => {
    const sources: SourceCursor[] = [
      { id: 'docker:redis', origin: 'docker', kind: 'docker', container: 'shop-redis-1', since: 0 },
    ];
    expect(
      parseDocker(
        framed([
          frame('dline', 'docker:redis', '2026-11-14T10:00:00.000000000Z 1:M Ready to accept connections'),
          frame('dline', 'docker:other', 'x'),
          frame('dline', 'docker:redis', 'more', 3),
        ]),
        sources,
      ),
    ).toEqual([
      { id: 'docker:redis', lines: ['2026-11-14T10:00:00.000000000Z 1:M Ready to accept connections'] },
    ]);
  });
});
