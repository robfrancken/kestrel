import { describe, expect, it } from 'vitest';

import { groupMatches } from '../dedupe';
import { buildFinding, findingIdOf, plainText, projectKey } from '../findings';
import { entryAffects, matchRecord, type Match } from '../match';
import { rate } from '../severity';
import { built, COMPOSER_FILE, GUZZLE, JINJA, OPENSSL, pkg, recorded, scanned } from './fixtures';

// Monitor applet design §4.6 steps 6–9 on OSV's recorded records: the entry that names the package and the first fixed
// version above the installed one; the severity's sources in order; records joined by alias; the fix within reach;
// OSV's text made plain.

const matchOf = (id: string, p = OPENSSL, offline = false): Match => {
  const match = matchRecord(recorded(id), p, offline);
  if (!match) throw new Error(`${id} doesn't match ${p.name}`);
  return match;
};

describe('matching (step 6)', () => {
  it('finds Ubuntu 24.04’s entry among every release’s, with the fix and its binaries', () => {
    const match = matchOf('UBUNTU-CVE-2024-2511');
    expect(match.affected.package).toMatchObject({ ecosystem: 'Ubuntu:24.04:LTS', name: 'openssl' });
    expect(match.fixedVersion).toBe('3.0.13-0ubuntu3.2');
    expect(match.fixedBinaries).toEqual([
      { name: 'libssl3t64', version: '3.0.13-0ubuntu3.2' },
      { name: 'openssl', version: '3.0.13-0ubuntu3.2' },
    ]);
  });

  it('takes the entry that covers the installed version when a record has one per release line', () => {
    expect(matchOf('GHSA-q559-8m2m-g699', GUZZLE).fixedVersion).toBe('7.4.5');
    expect(matchOf('GHSA-q559-8m2m-g699', pkg('Packagist', 'guzzlehttp/guzzle', '6.5.2')).fixedVersion).toBe(
      '6.5.8',
    );
  });

  it('matches nothing for another package, another release, or a withdrawn record', () => {
    expect(
      matchRecord(recorded('UBUNTU-CVE-2024-2511'), pkg('Ubuntu:24.04:LTS', 'curl', '1.0'), false),
    ).toBeNull();
    expect(
      matchRecord(recorded('UBUNTU-CVE-2024-2511'), pkg('Debian:12', 'openssl', '3.0.11-1'), false),
    ).toBeNull();
    const withdrawn = { ...recorded('GHSA-q559-8m2m-g699'), withdrawn: '2026-01-01T00:00:00Z' };
    expect(matchRecord(withdrawn, GUZZLE, false)).toBeNull();
  });

  it('offline, decides from the versions listed or the ranges, and never guesses', () => {
    const entry = (events: object[], versions?: string[]) => ({
      package: { ecosystem: 'npm', name: 'a' },
      ranges: [{ type: 'SEMVER', events }],
      ...(versions ? { versions } : {}),
    });
    const fixed = entry([{ introduced: '1.0.0' }, { fixed: '1.4.0' }]);
    expect(entryAffects(fixed, pkg('npm', 'a', '1.3.9'))).toBe(true);
    expect(entryAffects(fixed, pkg('npm', 'a', '1.4.0'))).toBe(false);
    expect(entryAffects(fixed, pkg('npm', 'a', '0.9.0'))).toBe(false);
    const lastAffected = entry([{ introduced: '0' }, { last_affected: '2.0.0' }]);
    expect(entryAffects(lastAffected, pkg('npm', 'a', '2.0.0'))).toBe(true);
    expect(entryAffects(lastAffected, pkg('npm', 'a', '2.0.1'))).toBe(false);
    expect(entryAffects(entry([], ['9.9.9']), pkg('npm', 'a', '9.9.9'))).toBe(true);
    expect(
      entryAffects(entry([{ introduced: '0' }, { fixed: '1.0.0' }]), pkg('npm', 'a', 'not-a-version')),
    ).toBe(false);
    // Offline, an entry that doesn't cover the version is no match.
    expect(
      matchRecord(recorded('GHSA-q559-8m2m-g699'), pkg('Packagist', 'guzzlehttp/guzzle', '7.4.5'), true),
    ).toBeNull();
    expect(matchRecord(recorded('GHSA-q559-8m2m-g699'), GUZZLE, true)?.fixedVersion).toBe('7.4.5');
  });
});

describe('severity (step 7)', () => {
  it('rates an OS package by its distro first, and keeps the CVSS score beside it', () => {
    expect(rate('os', [matchOf('UBUNTU-CVE-2024-2511')], [])).toEqual({
      severity: 'low',
      score: 5.9,
      scoreSource: 'distro',
    });
  });

  it('rates a dependency by CVSS 4.0, then 3.x', () => {
    expect(rate('backend', [matchOf('GHSA-q559-8m2m-g699', GUZZLE)], [])).toEqual({
      severity: 'high',
      score: 7.7,
      scoreSource: 'cvss3',
    });
    const jinja = groupMatches([matchOf('PYSEC-2019-217', JINJA), matchOf('GHSA-462w-v97r-4m45', JINJA)]);
    expect(rate('backend', jinja[0]!.matches, [])).toEqual({
      severity: 'high',
      score: 7.7,
      scoreSource: 'cvss4',
    });
  });

  it('falls back to GitHub’s rating, then an alias record’s, then unknown', () => {
    const bare = { ...matchOf('GHSA-q559-8m2m-g699', GUZZLE), record: built('GHSA-xxxx-xxxx-xxxx') };
    const moderate = built('GHSA-xxxx-xxxx-xxxx', { database_specific: { severity: 'MODERATE' } });
    expect(rate('backend', [{ ...bare, record: moderate }], [])).toEqual({
      severity: 'medium',
      score: null,
      scoreSource: 'ghsa',
    });
    expect(rate('backend', [bare], [recorded('GHSA-q559-8m2m-g699')])).toMatchObject({
      severity: 'high',
      scoreSource: 'cvss3',
    });
    expect(rate('backend', [bare], [])).toEqual({ severity: 'unknown', score: null, scoreSource: null });
  });

  it('reads only real rating names: one a prototype answers to is no rating (security review)', () => {
    const bare = { ...matchOf('GHSA-q559-8m2m-g699', GUZZLE), record: built('GHSA-xxxx-xxxx-xxxx') };
    const hostile = built('GHSA-xxxx-xxxx-xxxx', { database_specific: { severity: 'constructor' } });
    expect(rate('backend', [{ ...bare, record: hostile }], [])).toEqual({
      severity: 'unknown',
      score: null,
      scoreSource: null,
    });
    const ubuntu = matchOf('UBUNTU-CVE-2024-2511');
    const forged = {
      ...ubuntu,
      record: { ...ubuntu.record, severity: [{ type: 'Ubuntu', score: 'constructor' }] },
    };
    expect(typeof rate('os', [forged], []).severity).toBe('string');
  });

  it('ignores a vector it can’t read', () => {
    const odd = built('GHSA-xxxx-xxxx-xxxx', { severity: [{ type: 'CVSS_V3', score: 'CVSS:3.1/AV:Z' }] });
    const bare = { ...matchOf('GHSA-q559-8m2m-g699', GUZZLE), record: odd };
    expect(rate('backend', [bare], []).severity).toBe('unknown');
  });
});

describe('dedupe (step 8)', () => {
  it('joins records that share an alias, under the CVE id', () => {
    const groups = groupMatches([matchOf('PYSEC-2019-217', JINJA), matchOf('GHSA-462w-v97r-4m45', JINJA)]);
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({
      primaryId: 'CVE-2019-10906',
      aliases: ['GHSA-462w-v97r-4m45', 'PYSEC-2019-217'],
    });
    // The record with a summary comes first: the finding's text is its.
    expect(groups[0]!.matches[0]!.record.id).toBe('GHSA-462w-v97r-4m45');
  });

  it('takes a distro record’s single upstream CVE as its id, never a notice’s many', () => {
    expect(groupMatches([matchOf('UBUNTU-CVE-2024-2511')])[0]).toMatchObject({
      primaryId: 'CVE-2024-2511',
      aliases: ['UBUNTU-CVE-2024-2511'],
    });
    const notice = {
      ...matchOf('UBUNTU-CVE-2024-2511'),
      record: built('USN-7000-1', { upstream: ['CVE-2024-1', 'CVE-2024-2'] }),
    };
    expect(groupMatches([notice])[0]).toMatchObject({ primaryId: 'USN-7000-1', aliases: [] });
  });

  it('keeps unrelated records apart', () => {
    const groups = groupMatches([
      matchOf('GHSA-q559-8m2m-g699', GUZZLE),
      matchOf('GHSA-wm3w-8rrp-j577', GUZZLE),
    ]);
    expect(groups.map((group) => group.primaryId).sort()).toEqual(['CVE-2022-31091', 'CVE-2026-67355']);
  });
});

describe('the finding (step 9)', () => {
  const openssl = groupMatches([matchOf('UBUNTU-CVE-2024-2511')])[0]!;
  const finding = (facts = {}) =>
    buildFinding(scanned(OPENSSL), openssl, rate('os', openssl.matches, []), facts);

  it('says Apply updates fixes it when a pending update reaches the fixing binary’s version', () => {
    expect(finding({ pending: new Map([['libssl3t64', '3.0.13-0ubuntu3.2']]) })).toMatchObject({
      fixedVersion: '3.0.13-0ubuntu3.2',
      fixOnServer: true,
      fixRoute: 'applyUpdates',
    });
    expect(finding({ pending: new Map([['libssl3t64', '3.0.13-0ubuntu3.1']]) })).toMatchObject({
      fixOnServer: false,
      fixRoute: 'notInArchive',
    });
  });

  it('without the fixing binaries named (Debian), checks the pending update of the source package', () => {
    const debian = { ...openssl.matches[0]!, fixedBinaries: [] };
    const rated = rate('os', [debian], []);
    const build = (pending: Map<string, string>) =>
      buildFinding(scanned(OPENSSL), { ...openssl, matches: [debian] }, rated, { pendingBySource: pending });
    expect(build(new Map([['openssl', '3.0.13-0ubuntu3.2']]))).toMatchObject({ fixRoute: 'applyUpdates' });
    expect(build(new Map())).toMatchObject({ fixRoute: 'notInArchive', fixOnServer: false });
  });

  it('says Ubuntu Pro only for a +esm fix, and deploy for a dependency the Project already fixed', () => {
    const esm = { ...openssl.matches[0]!, fixedVersion: '3.0.13-0ubuntu3.2+esm1', fixedBinaries: [] };
    expect(
      buildFinding(scanned(OPENSSL), { ...openssl, matches: [esm] }, rate('os', [esm], []), {}),
    ).toMatchObject({
      fixRoute: 'proOnly',
    });
    const guzzle = groupMatches([matchOf('GHSA-q559-8m2m-g699', GUZZLE)])[0]!;
    const deployed = (version: string) =>
      buildFinding(scanned(GUZZLE, 'backend', COMPOSER_FILE), guzzle, rate('backend', guzzle.matches, []), {
        projectVersions: new Map([[projectKey('Packagist', 'guzzlehttp/guzzle'), version]]),
      });
    expect(deployed('7.5.0')).toMatchObject({ fixOnServer: null, fixRoute: 'deploy' });
    expect(deployed('7.4.4')).toMatchObject({ fixRoute: null });
  });

  it('carries OSV’s text as plain text, its links https only and advisories first', () => {
    const built = finding();
    expect(built.summary.length).toBeGreaterThan(0);
    expect(built.summary).not.toContain('\n');
    expect(built.references[0]).toBe('https://ubuntu.com/security/notices/USN-6937-1');
    expect(built.references.every((url) => url.startsWith('https://'))).toBe(true);
    expect(built.findingId).toBe(findingIdOf('CVE-2024-2511', scanned(OPENSSL)));
    expect(built.findingId).not.toBe(findingIdOf('CVE-2024-2511', scanned(OPENSSL, 'os', COMPOSER_FILE)));
  });

  it('takes control and reordering characters out of OSV’s text', () => {
    const esc = String.fromCharCode(0x1b);
    const rlo = String.fromCharCode(0x202e);
    expect(plainText(`a${esc}[31mb${rlo}c\n d`, 100, true)).toBe('a[31mbc d');
    expect(plainText(`a${esc}b\n\tc`, 100, false)).toBe('ab\n\tc');
    expect(Buffer.byteLength(plainText('é'.repeat(100), 21, true))).toBeLessThanOrEqual(21);
  });

  it('refuses a link that isn’t https, or carries credentials', () => {
    const record = built('GHSA-xxxx-xxxx-xxxx', {
      references: [
        { type: 'WEB', url: 'http://example.com/a' },
        { type: 'WEB', url: 'javascript:alert(1)' },
        { type: 'WEB', url: 'https://user:pass@example.com/' },
        { type: 'WEB', url: 'https://example.com/ok' },
      ],
    });
    const group = {
      primaryId: 'GHSA-xxxx-xxxx-xxxx',
      aliases: [],
      matches: [{ ...matchOf('GHSA-q559-8m2m-g699', GUZZLE), record }],
    };
    expect(
      buildFinding(scanned(GUZZLE, 'backend', COMPOSER_FILE), group, rate('backend', group.matches, []), {})
        .references,
    ).toEqual(['https://example.com/ok']);
  });
});
