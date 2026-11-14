import { describe, expect, it } from 'vitest';

import { matchRecord } from '../match';
import { askedEcosystems, coversEcosystem } from '../streams';
import { built, pkg } from './fixtures';

// RHEL's OSV ecosystems name a product stream rpm can't tell apart (server observability, contract 2.64.0): a RHEL
// package, listed under its product, is asked about in each stream, and a record of any of them names it.

const NODEJS = pkg('Red Hat:enterprise_linux:9', 'nodejs', '1:16.20.1-1.el9');
const advisory = (stream: string) =>
  built('RHSA-2026-1234', {
    affected: [
      {
        package: { ecosystem: `Red Hat:enterprise_linux:9::${stream}`, name: 'nodejs' },
        ranges: [{ type: 'ECOSYSTEM', events: [{ introduced: '0' }, { fixed: '1:16.20.2-3.el9_2' }] }],
      },
    ],
  });

describe('Red Hat’s streams', () => {
  it('asks about a product in its base system’s and application stream’s ecosystems, and anything else as it is', () => {
    expect(askedEcosystems('Red Hat:enterprise_linux:9')).toEqual([
      'Red Hat:enterprise_linux:9::baseos',
      'Red Hat:enterprise_linux:9::appstream',
    ]);
    expect(askedEcosystems('Rocky Linux:9')).toEqual(['Rocky Linux:9']);
    expect(askedEcosystems('Red Hat:enterprise_linux:9::baseos')).toEqual([
      'Red Hat:enterprise_linux:9::baseos',
    ]);
    expect(coversEcosystem('Red Hat:enterprise_linux:9::appstream', 'Red Hat:enterprise_linux:9')).toBe(true);
    expect(coversEcosystem('Red Hat:enterprise_linux:8::appstream', 'Red Hat:enterprise_linux:9')).toBe(
      false,
    );
    expect(coversEcosystem('Rocky Linux:9', 'Red Hat:enterprise_linux:9')).toBe(false);
  });

  it('matches a stream’s record to the product’s package, in rpm’s order, online and offline', () => {
    for (const offline of [false, true])
      expect(matchRecord(advisory('appstream'), NODEJS, offline)?.fixedVersion).toBe('1:16.20.2-3.el9_2');
    expect(matchRecord(advisory('appstream'), { ...NODEJS, version: '1:16.20.2-3.el9_2' }, true)).toBeNull();
    expect(matchRecord(advisory('appstream'), { ...NODEJS, ecosystem: 'Rocky Linux:9' }, false)).toBeNull();
  });
});
