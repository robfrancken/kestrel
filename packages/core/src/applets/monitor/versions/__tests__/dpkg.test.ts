import { describe, expect, it } from 'vitest';

import { compareDpkgVersions, isDpkgVersion } from '../dpkg';

// Monitor applet design §4.4 ("Updates and the kernel") and §6: the Debian comparator, checked against dpkg's own
// vectors (lib/dpkg/t/t-version.c's test_version_compare, and the table in scripts/t/Dpkg_Version.t), real Debian and
// Ubuntu package versions, and Ubuntu kernel versions and ABIs. Each vector reads `a <op> b`; every vector is also
// checked the other way round, and every version against itself.

type Order = '<' | '=' | '>';
type Vector = readonly [string, Order, string];

const FLIPPED: Record<Order, Order> = { '<': '>', '=': '=', '>': '<' };

const order = (a: string, b: string): Order => {
  const result = compareDpkgVersions(a, b);
  return result < 0 ? '<' : result > 0 ? '>' : '=';
};

/** t-version.c's test_version_compare, its (epoch, version, revision) objects written as version text. */
const T_VERSION: Vector[] = [
  ['1:0', '<', '2:0'],
  ['1-1', '<', '2-1'],
  ['1-1', '<', '1-2'],
  ['0-0', '=', '0-0'],
  ['0-00', '=', '00-0'],
  ['1:2-3', '=', '1:2-3'],
  ['0:0-0', '<', '1:0-0'],
  ['a-0', '<', 'b-0'],
  ['0-a', '<', '0-b'],
];

/** Dpkg_Version.t's table of comparisons. */
const DPKG_VERSION_T: Vector[] = [
  ['1.0', '=', '1.0'],
  ['1.0', '<', '2.0'],
  ['2.2~rc-4', '<', '2.2-1'],
  ['1.0000-1', '=', '1.0-1'],
  ['1', '=', '0:1'],
  ['0', '=', '0:0-0'],
  ['2:2.5', '>', '1:7.5'],
  ['1:0foo', '>', '0foo'],
  ['0:0foo', '=', '0foo'],
  ['0foo', '=', '0foo'],
  ['0foo-0', '=', '0foo'],
  ['0foo', '>', '0fo'],
  ['0foo-0', '<', '0foo+'],
  ['0foo~1', '<', '0foo'],
  ['0foo~foo+Bar', '<', '0foo~foo+bar'],
  ['0foo~~', '<', '0foo~'],
  ['1~', '<', '1'],
  ['12345+that-really-is-some-ver-0', '<', '12345+that-really-is-some-ver-10'],
  ['0foo-0', '<', '0foo-01'],
  ['0foo.bar', '>', '0foobar'],
  ['0foo.bar', '>', '0foo1bar'],
  ['0foo.bar', '>', '0foo0bar'],
  ['0foo1bar-1', '<', '0foobar-1'],
  ['0foo2.0', '>', '0foo2'],
  ['0foo2.0.0', '<', '0foo2.10.0'],
  ['0foo2.0', '<', '0foo2.0.0'],
  ['0foo2.0', '<', '0foo2.10'],
  ['0foo2.1', '<', '0foo2.10'],
  ['1.09', '=', '1.9'],
  ['1.0.8+nmu1', '>', '1.0.8'],
  ['3.11', '>', '3.10+nmu1'],
  ['0.9j-20080306-4', '>', '0.9i-20070324-2'],
  ['1.2.0~b7-1', '>', '1.2.0~b6-1'],
  ['1.011-1', '>', '1.06-2'],
  ['0.0.9+dfsg1-1', '>', '0.0.8+dfsg1-3'],
  ['4.6.99+svn6582-1', '>', '4.6.99+svn6496-1'],
  ['53', '>', '52'],
  ['0.9.9~pre122-1', '>', '0.9.9~pre111-1'],
  ['2:2.3.2-2+lenny2', '>', '2:2.3.2-2'],
  ['1:3.8.1-1', '>', '3.8.GA-1'],
  ['1.0.1+gpl-1', '<', '1:1.0-1'],
  ['1a', '<', '1000a'],
];

/** Policy §5.6.12's rules one at a time, and versions Debian and Ubuntu ship. */
const PACKAGES: Vector[] = [
  ['1.0', '=', '1.0-0'],
  ['1.0~rc1', '<', '1.0'],
  ['1.0~rc1', '<', '1.0~rc2'],
  ['0~', '<', '0'],
  ['1.0+b1', '>', '1.0'],
  ['1.0-1ubuntu1', '>', '1.0-1'],
  ['1.0-1ubuntu0.1', '>', '1.0-1build1'],
  ['2.7.4+reloaded2-13ubuntu1', '>', '2.7.4+reloaded2-13'],
  ['2.7.4+reloaded2-13ubuntu1', '<', '2.7.4+reloaded3-1'],
  ['2.39-0ubuntu8.3', '<', '2.39-0ubuntu8.10'],
  ['3.0.13-0ubuntu3.4', '>', '3.0.13-0ubuntu3'],
  ['1.2.3-1ubuntu0.1+esm1', '>', '1.2.3-1ubuntu0.1'],
  ['2.36-9+deb12u7', '<', '2.36-9+deb12u10'],
  ['1:9.18.28-1~deb12u2', '<', '1:9.18.28-1'],
  ['1:2.30-1', '>', '9.9-9'],
];

/** Ubuntu kernels: `linux-image-<abi>` package versions, and the ABIs `uname -r` prints. */
const KERNELS: Vector[] = [
  ['6.8.0-45.45', '<', '6.8.0-100.100'],
  ['5.15.0-122.132', '>', '5.15.0-91.101'],
  ['6.8.0-45.45~22.04.1', '<', '6.8.0-45.45'],
  ['6.8.0-49.49~22.04.1', '>', '6.8.0-45.45'],
  ['6.8.0-45-generic', '<', '6.8.0-100-generic'],
  ['5.15.0-91-generic', '<', '5.15.0-122-generic'],
  ['6.8.0-45-generic', '=', '6.8.0-45-generic'],
];

const VECTORS: Vector[] = [...T_VERSION, ...DPKG_VERSION_T, ...PACKAGES, ...KERNELS];

describe('compareDpkgVersions', () => {
  it.each(VECTORS)('%s %s %s, both ways round', (a, expected, b) => {
    expect(order(a, b)).toBe(expected);
    expect(order(b, a)).toBe(FLIPPED[expected]);
  });

  it('holds every version equal to itself', () => {
    for (const version of VECTORS.flatMap(([a, , b]) => [a, b])) expect(order(version, version)).toBe('=');
  });

  it('returns -1, 0 or 1', () => {
    expect(compareDpkgVersions('0foo.bar', '0foobar')).toBe(1);
    expect(compareDpkgVersions('1.0~rc1', '1.0')).toBe(-1);
    expect(compareDpkgVersions('1.0', '1.0-0')).toBe(0);
  });

  it('sorts an Ubuntu kernel series oldest first, HWE backports before the release they backport', () => {
    const ascending = [
      '6.8.0-31.31',
      '6.8.0-35.36',
      '6.8.0-41.41',
      '6.8.0-45.45~22.04.1',
      '6.8.0-45.45',
      '6.8.0-48.48',
      '6.8.0-100.100',
      '6.11.0-8.8',
    ];
    expect([...ascending].reverse().sort(compareDpkgVersions)).toEqual(ascending);
    for (const [n, older] of ascending.entries())
      for (const newer of ascending.slice(n + 1)) expect(order(older, newer)).toBe('<');
  });

  it('compares epochs as numbers of any length', () => {
    expect(order('10:1', '9:1')).toBe('>');
    expect(order('007:1', '7:1')).toBe('=');
    expect(order(`${'9'.repeat(40)}:1`, `1${'0'.repeat(40)}:1`)).toBe('<');
  });
});

describe('isDpkgVersion', () => {
  it('takes what dpkg takes', () => {
    for (const version of [
      '0',
      '1.0',
      '1:2.30-1ubuntu4',
      '2:1.0~rc1+dfsg-1',
      '6.8.0-45.45~22.04.1',
      '12345+that-really-is-some-ver-0',
      '1:1.0:2-1',
      '2147483647:1',
      `1.${'0'.repeat(126)}`,
    ])
      expect(isDpkgVersion(version), version).toBe(true);
  });

  it('refuses what dpkg refuses or warns about, and anything over 128 characters', () => {
    for (const text of [
      '',
      ' 1.0',
      '1.0 ',
      '1.0\n',
      'a1.0',
      '(none)',
      '1:',
      ':1.0',
      'x:1.0',
      '1.0:2',
      '-1',
      '1.0-',
      '1.0-1:2',
      '1.0-1_2',
      '1.0_1',
      '1.0/1',
      '2147483648:1',
      `1.${'0'.repeat(127)}`,
    ])
      expect(isDpkgVersion(text), JSON.stringify(text)).toBe(false);
  });

  it('refuses very long text at once', () => {
    const started = performance.now();
    expect(isDpkgVersion('1'.repeat(1_000_000))).toBe(false);
    expect(performance.now() - started).toBeLessThan(50);
  });
});
