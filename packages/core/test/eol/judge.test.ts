import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { MONITOR_EOL_PRODUCTS, MonitorEolItemSchema } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { parseEolAnswer, type EolData } from '#core/eol/feed';
import { eolStatus, judgeEol, judgeServer } from '#core/eol/judge';
import type { InstalledProduct } from '#core/eol/read';
import { compareVersions, releaseOf, type EolRelease } from '#core/eol/releases';

// Monitor applet design §4.7 and MON-25 (WP 16.12): the judgment, against endoflife.date's answers as recorded on
// 2026-11-14 (fixtures/endoflife). A distro build follows the OS release; anything else follows upstream.

const FIXTURES = fileURLToPath(new URL('./fixtures/endoflife/', import.meta.url));
const NOW = Date.parse('2026-11-14T09:00:00.000Z');
const DATA: EolData = {
  fetchedAt: '2026-11-14T00:00:00.000Z',
  products: Object.fromEntries(
    MONITOR_EOL_PRODUCTS.map((product) => [
      product,
      parseEolAnswer(readFileSync(`${FIXTURES}${product}.json`, 'utf8')),
    ]),
  ),
};
const NOBLE: InstalledProduct = { product: 'ubuntu', version: '24.04', origin: 'distro' };
const BOOKWORM: InstalledProduct = { product: 'debian', version: '12', origin: 'distro' };
const SERVER = { kind: 'server' } as const;

const judge = (item: InstalledProduct, os: InstalledProduct | null = NOBLE, data: EolData | null = DATA) =>
  judgeEol(item, os, data, NOW, SERVER);

describe('end of life', () => {
  it('lets a distro build follow the OS release, whatever upstream says of its version', () => {
    // nginx 1.24, MySQL 8.0 and Redis 7.0 ended upstream; Ubuntu 24.04 supports its own builds until 2029.
    for (const [product, version, origin] of [
      ['nginx', '1.24.0', 'distro'],
      ['mysql', '8.0.40', 'distro'],
      ['redis', '7.0.15', 'distroUniverse'],
    ] as const)
      expect(judge({ product, version, origin })).toMatchObject({
        follows: 'os',
        status: 'supported',
        eolFrom: '2029-05-31T00:00:00.000Z',
        latest: null,
        severity: null,
      });
    expect(judge({ product: 'php', version: '8.3.6', origin: 'distro' })).toEqual({
      product: 'php',
      version: '8.3.6',
      release: '8.3',
      origin: 'distro',
      follows: 'os',
      status: 'supported',
      eolFrom: '2029-05-31T00:00:00.000Z',
      eoasFrom: '2029-05-31T00:00:00.000Z',
      latest: null,
      severity: null,
      where: SERVER,
    });
  });

  it('lets a PPA’s, NodeSource’s or another upstream build follow upstream, and says when it is behind', () => {
    expect(judge({ product: 'php', version: '8.1.31', origin: 'ppa' })).toMatchObject({
      release: '8.1',
      follows: 'upstream',
      status: 'ended',
      eolFrom: '2025-12-31T00:00:00.000Z',
      latest: '8.1.34',
      severity: 'high',
    });
    expect(judge({ product: 'php', version: '8.3.14', origin: 'ppa' })).toMatchObject({
      status: 'securityOnly',
      eoasFrom: '2025-12-31T00:00:00.000Z',
      eolFrom: '2027-12-31T00:00:00.000Z',
      latest: '8.3.36',
      severity: null,
    });
    // Up to date: no latest to show.
    expect(judge({ product: 'nodejs', version: '22.23.5', origin: 'nodesource' })).toMatchObject({
      release: '22',
      status: 'securityOnly',
      latest: null,
    });
    expect(judge({ product: 'postgresql', version: '17.2', origin: 'upstream' })).toMatchObject({
      release: '17',
      status: 'supported',
      latest: '17.12',
    });
    // MariaDB 13.0 ends on 2026-12-31: within 90 days.
    expect(judge({ product: 'mariadb', version: '13.0.2', origin: 'upstream' })).toMatchObject({
      release: '13.0',
      status: 'endingSoon',
      severity: 'info',
    });
  });

  it('judges the OS release by its own dates', () => {
    expect(judge(NOBLE)).toMatchObject({
      release: '24.04',
      follows: 'os',
      status: 'supported',
      latest: null,
    });
    // Debian 12: active support ended in July, security fixes until 2028.
    expect(judge(BOOKWORM, BOOKWORM)).toMatchObject({
      status: 'securityOnly',
      eolFrom: '2028-06-30T00:00:00.000Z',
    });
    expect(judge({ product: 'ubuntu', version: '20.04', origin: 'distro' })).toMatchObject({
      status: 'ended',
      severity: 'high',
    });
    // A distro build on an ended release has ended too.
    const focal = { product: 'ubuntu', version: '20.04', origin: 'distro' } as const;
    expect(judge({ product: 'php', version: '7.4.3', origin: 'distro' }, focal)).toMatchObject({
      follows: 'os',
      status: 'ended',
    });
  });

  it('says unknown, with no dates, without data or a release the data lists', () => {
    for (const item of [
      judge({ product: 'php', version: '8.3.14', origin: 'ppa' }, NOBLE, null),
      judge({ product: 'php', version: '9.9.0', origin: 'ppa' }),
      judge({ product: 'nginx', version: '1.24.0', origin: 'distro' }, null),
      judge({ product: 'ubuntu', version: '99.04', origin: 'distro' }),
    ])
      expect(item).toMatchObject({
        status: 'unknown',
        eolFrom: null,
        eoasFrom: null,
        latest: null,
        severity: null,
      });
    expect(judge({ product: 'php', version: '8.3.14', origin: 'ppa' }, NOBLE, null).release).toBeNull();
  });

  it('falls back on the flags when a date is missing', () => {
    const release = (fields: Partial<EolRelease>): EolRelease => ({
      name: '1',
      isEol: null,
      eolFrom: null,
      isEoas: null,
      eoasFrom: null,
      latest: null,
      ...fields,
    });
    expect(eolStatus(release({ isEol: true }), NOW)).toBe('ended');
    expect(eolStatus(release({ isEoas: true }), NOW)).toBe('securityOnly');
    expect(eolStatus(release({ isEol: true, eolFrom: '2030-01-01' }), NOW)).toBe('supported');
    expect(eolStatus(release({}), NOW)).toBe('supported');
  });

  it('lists a server’s products in the contract’s shape: the OS first, then each product newest first', () => {
    const items = judgeServer(
      {
        os: NOBLE,
        installed: [
          { product: 'redis', version: '7.0.15', origin: 'distroUniverse' },
          { product: 'php', version: '8.1.31', origin: 'ppa' },
          { product: 'php', version: '8.3.14', origin: 'ppa' },
          { product: 'nodejs', version: '22.11.0', origin: 'nodesource' },
        ],
      },
      DATA,
      NOW,
    );
    expect(items.map((item) => `${item.product} ${item.version}`)).toEqual([
      'ubuntu 24.04',
      'php 8.3.14',
      'php 8.1.31',
      'nodejs 22.11.0',
      'redis 7.0.15',
    ]);
    for (const item of items) expect(MonitorEolItemSchema.parse(item)).toEqual(item);
  });
});

describe('a version’s release', () => {
  const releases = (...names: string[]): EolRelease[] =>
    names.map((name) => ({ name, isEol: null, eolFrom: null, isEoas: null, eoasFrom: null, latest: null }));

  it('is the longest run of its leading parts', () => {
    const mariadb = releases('10.1', '10.11', '11.4');
    expect(releaseOf(mariadb, '10.11.8')?.name).toBe('10.11');
    expect(releaseOf(mariadb, '10.1.48')?.name).toBe('10.1');
    expect(releaseOf(releases('9.6', '16', '17'), '16.4')?.name).toBe('16');
    expect(releaseOf(releases('9.6', '16', '17'), '9.6.24')?.name).toBe('9.6');
    expect(releaseOf(releases('24.04'), '24.04')?.name).toBe('24.04');
    expect(releaseOf(releases('9'), '9.4')?.name).toBe('9');
    expect(releaseOf(releases('8.3'), '8')).toBeNull();
  });

  it('compares versions by number', () => {
    expect(compareVersions('8.3.9', '8.3.14')).toBe(-1);
    expect(compareVersions('8.3', '8.3.0')).toBe(0);
    expect(compareVersions('10.11.8', '10.2')).toBe(1);
  });
});
