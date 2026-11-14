import { describe, expect, it } from 'vitest';

import { compareRpmVersions, isRpmVersion } from '../rpm';

// Monitor applet design §4.4 ("Updates and the kernel") and §6: the RPM comparator, checked against rpm's own vectors
// (tests/rpmvercmp.at, including the oddities it documents), EVRs with epochs and releases, and Rocky Linux kernels.
// rpmvercmp.at's versions hold no hyphen and no colon, so comparing them as EVRs compares them with rpmvercmp alone.
// Each vector reads `a <op> b`; every vector is also checked the other way round, and every version against itself.

type Order = '<' | '=' | '>';
type Vector = readonly [string, Order, string];

const FLIPPED: Record<Order, Order> = { '<': '>', '=': '=', '>': '<' };

const order = (a: string, b: string): Order => {
  const result = compareRpmVersions(a, b);
  return result < 0 ? '<' : result > 0 ? '>' : '=';
};

/** rpmvercmp.at, each pair once (the file lists most both ways round). */
const RPMVERCMP_AT: Vector[] = [
  ['1.0', '=', '1.0'],
  ['1.0', '<', '2.0'],
  ['2.0.1', '=', '2.0.1'],
  ['2.0', '<', '2.0.1'],
  ['2.0.1a', '=', '2.0.1a'],
  ['2.0.1a', '>', '2.0.1'],
  ['5.5p1', '=', '5.5p1'],
  ['5.5p1', '<', '5.5p2'],
  ['5.5p10', '=', '5.5p10'],
  ['5.5p1', '<', '5.5p10'],
  ['10xyz', '<', '10.1xyz'],
  ['xyz10', '=', 'xyz10'],
  ['xyz10', '<', 'xyz10.1'],
  ['xyz.4', '=', 'xyz.4'],
  ['xyz.4', '<', '8'],
  ['xyz.4', '<', '2'],
  ['5.5p2', '<', '5.6p1'],
  ['5.6p1', '<', '6.5p1'],
  ['6.0.rc1', '>', '6.0'],
  ['10b2', '>', '10a1'],
  ['10a2', '<', '10b2'],
  ['1.0aa', '=', '1.0aa'],
  ['1.0a', '<', '1.0aa'],
  ['10.0001', '=', '10.0001'],
  ['10.0001', '=', '10.1'],
  ['10.0001', '<', '10.0039'],
  ['4.999.9', '<', '5.0'],
  ['20101121', '=', '20101121'],
  ['20101121', '<', '20101122'],
  ['2_0', '=', '2_0'],
  ['2.0', '=', '2_0'],
  // RhBug:178798: separators alone never decide.
  ['a', '=', 'a'],
  ['a+', '=', 'a+'],
  ['a+', '=', 'a_'],
  ['+a', '=', '+a'],
  ['+a', '=', '_a'],
  ['+_', '=', '+_'],
  ['_+', '=', '+_'],
  ['_+', '=', '_'],
  ['+', '=', '_'],
  // Tilde.
  ['1.0~rc1', '=', '1.0~rc1'],
  ['1.0~rc1', '<', '1.0'],
  ['1.0~rc1', '<', '1.0~rc2'],
  ['1.0~rc1~git123', '=', '1.0~rc1~git123'],
  ['1.0~rc1~git123', '<', '1.0~rc1'],
  // Caret.
  ['1.0^', '=', '1.0^'],
  ['1.0^', '>', '1.0'],
  ['1.0^git1', '=', '1.0^git1'],
  ['1.0^git1', '>', '1.0'],
  ['1.0^git1', '<', '1.0^git2'],
  ['1.0^git1', '<', '1.01'],
  ['1.0^20160101', '=', '1.0^20160101'],
  ['1.0^20160101', '<', '1.0.1'],
  ['1.0^20160101^git1', '=', '1.0^20160101^git1'],
  ['1.0^20160102', '>', '1.0^20160101^git1'],
  // Tilde and caret together.
  ['1.0~rc1^git1', '=', '1.0~rc1^git1'],
  ['1.0~rc1^git1', '>', '1.0~rc1'],
  ['1.0^git1~pre', '=', '1.0^git1~pre'],
  ['1.0^git1', '>', '1.0^git1~pre'],
  // The oddities rpmvercmp.at keeps to catch a change: RhBug:811992 (a letter run sorts by its letters, against the
  // next segment), and non-ASCII characters, which only separate.
  ['1b.fc17', '<', '1.fc17'],
  ['1g.fc17', '>', '1.fc17'],
  ['1.1.α', '=', '1.1.β'],
  ['1.1.αα', '=', '1.1.α'],
  ['1.1.ββ', '=', '1.1.αα'],
];

/** Whole EVRs: the epoch first, then the version, then the release when both sides have one. */
const EVRS: Vector[] = [
  ['1:1.0-1', '>', '2.0-1'],
  ['2:1.0-1', '>', '1:9.9-9'],
  ['0:1.0-1', '=', '1.0-1'],
  ['010:1.0-1', '=', '10:1.0-1'],
  ['1.0-1', '<', '1.0-2'],
  ['1.0-9.el9', '<', '1.0-10.el9'],
  ['1.0-1.el9', '<', '1.0-1.el9_4'],
  ['1.0~rc1-1', '<', '1.0-1'],
  ['1.0', '=', '1.0-5'],
  ['1.0', '<', '1.1-1'],
  ['8.2.2637-21.el9', '<', '2:8.2.2637-20.el9_1'],
  ['1:3.0.7-28.el9_4', '<', '1:3.2.2-6.el9_5'],
  ['2.34-100.el9_4.2', '<', '2.34-100.el9_4.4'],
  ['0:2.34-100.el9', '<', '0:2.34-125.el9_5.1'],
];

/** Rocky Linux kernels, as `rpm -q kernel-core --qf '%{VERSION}-%{RELEASE}'` prints them. */
const KERNELS: Vector[] = [
  ['5.14.0-427.13.1.el9_4', '<', '5.14.0-503.11.1.el9_5'],
  ['5.14.0-427.13.1.el9_4', '<', '5.14.0-427.40.1.el9_4'],
  ['5.14.0-362.24.1.el9_3', '<', '5.14.0-427.13.1.el9_4'],
  ['4.18.0-553.el8_10', '<', '5.14.0-70.13.1.el9_0'],
];

const VECTORS: Vector[] = [...RPMVERCMP_AT, ...EVRS, ...KERNELS];

describe('compareRpmVersions', () => {
  it.each(VECTORS)('%s %s %s, both ways round', (a, expected, b) => {
    expect(order(a, b)).toBe(expected);
    expect(order(b, a)).toBe(FLIPPED[expected]);
  });

  it('holds every version equal to itself', () => {
    for (const version of VECTORS.flatMap(([a, , b]) => [a, b])) expect(order(version, version)).toBe('=');
  });

  it('returns -1, 0 or 1', () => {
    expect(compareRpmVersions('10b2', '10a1')).toBe(1);
    expect(compareRpmVersions('1.0^git1', '1.01')).toBe(-1);
    expect(compareRpmVersions('2.0', '2_0')).toBe(0);
  });

  it('sorts a Rocky Linux 9 kernel series oldest first', () => {
    const ascending = [
      '5.14.0-70.13.1.el9_0',
      '5.14.0-162.6.1.el9_1',
      '5.14.0-284.11.1.el9_2',
      '5.14.0-362.8.1.el9_3',
      '5.14.0-362.24.1.el9_3',
      '5.14.0-427.13.1.el9_4',
      '5.14.0-427.42.1.el9_4',
      '5.14.0-503.11.1.el9_5',
    ];
    expect([...ascending].reverse().sort(compareRpmVersions)).toEqual(ascending);
    for (const [n, older] of ascending.entries())
      for (const newer of ascending.slice(n + 1)) expect(order(older, newer)).toBe('<');
  });

  it('compares numeric segments of any length', () => {
    expect(order(`1.${'9'.repeat(40)}`, `1.1${'0'.repeat(40)}`)).toBe('<');
    expect(order(`${'9'.repeat(40)}:1`, `1${'0'.repeat(40)}:1`)).toBe('<');
  });
});

describe('isRpmVersion', () => {
  it('takes EVRs rpm builds', () => {
    for (const version of [
      '1.0',
      '1.0-1',
      '5.14.0-427.13.1.el9_4',
      '1:3.2.2-6.el9_5',
      '0:2.34-100.el9',
      '1.0^git1-1',
      '1.0~rc1-0.1.el9',
      '4294967295:1-1',
      `1.${'0'.repeat(126)}`,
    ])
      expect(isRpmVersion(version), version).toBe(true);
  });

  it('refuses anything else, and anything over 128 characters', () => {
    for (const text of [
      '',
      '(none)',
      'package kernel-core is not installed',
      ' 1.0-1',
      '1.0-1\n',
      '1.0 -1',
      '1.0-1-1',
      '-1',
      '1.0-',
      '1:',
      ':1.0-1',
      'a:1.0-1',
      '1:2:3-1',
      '1.0/1-1',
      '~1.0-1',
      '1.0-.1',
      '4294967296:1-1',
      `1.${'0'.repeat(127)}`,
    ])
      expect(isRpmVersion(text), JSON.stringify(text)).toBe(false);
  });

  it('refuses very long text at once', () => {
    const started = performance.now();
    expect(isRpmVersion('1'.repeat(1_000_000))).toBe(false);
    expect(performance.now() - started).toBeLessThan(50);
  });
});
