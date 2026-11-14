import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { osEcosystem, osFamily, parseDpkg, parseRpm, type OsEcosystem } from '../os';
import { globMatches, privateTest } from '../private';
import type { FoundPackage } from '../types';

// Monitor applet design §4.6 steps 1 and 2: the OS's packages as OSV names them (dpkg's source packages, rpm's
// names and EVRs, the ecosystem from os-release), and the private filter over every package.

const FIXTURES = new URL('../../../../../test/monitor/fixtures/', import.meta.url);
const lines = (file: string): string[] => readFileSync(new URL(file, FIXTURES), 'utf8').trimEnd().split('\n');
const ecosystem = (id: string, version: string): OsEcosystem => {
  const found = osEcosystem({ id, version });
  if (!found) throw new Error(`No ecosystem for ${id} ${version}`);
  return found;
};

describe('the OS’s ecosystem', () => {
  it('names Debian by major, Ubuntu with :LTS for an LTS, Rocky and Alma by major, and nothing else', () => {
    expect(ecosystem('debian', '12').of('1.0')).toBe('Debian:12');
    expect(ecosystem('ubuntu', '24.04').of('1.0')).toBe('Ubuntu:24.04:LTS');
    expect(ecosystem('ubuntu', '24.04').of('2.0.7-1ubuntu0.1+esm1')).toBe('Ubuntu:Pro:24.04:LTS');
    expect(ecosystem('ubuntu', '24.10').of('1.0+esm1')).toBe('Ubuntu:24.10');
    expect(ecosystem('ubuntu', '23.04').of('1.0')).toBe('Ubuntu:23.04');
    expect(ecosystem('rocky', '9.7').of('1:3.0.7-27.el9')).toBe('Rocky Linux:9');
    expect(ecosystem('almalinux', '9.4')).toMatchObject({ family: 'rpm' });
    expect(ecosystem('almalinux', '9.4').of('1')).toBe('AlmaLinux:9');
    for (const os of [
      { id: 'rhel', version: '9.4' },
      { id: 'fedora', version: '40' },
      { id: 'ubuntu', version: 'noble' },
      null,
    ])
      expect(osEcosystem(os)).toBeNull();
  });

  it('names RHEL by the product its CPE_NAME names, without the stream, and reads every rpm system (2.64.0)', () => {
    const rhel = { id: 'rhel', version: '9.4' };
    expect(osEcosystem(rhel, 'cpe:/o:redhat:enterprise_linux:9::baseos')?.of('1:3.0.7-27.el9')).toBe(
      'Red Hat:enterprise_linux:9',
    );
    expect(osEcosystem(rhel, 'cpe:/o:redhat:enterprise_linux:10.0')?.of('1')).toBe(
      'Red Hat:enterprise_linux:10.0',
    );
    for (const cpe of [
      null,
      '',
      'cpe:/o:rocky:rocky:9',
      'cpe:/o:redhat:Enterprise_Linux:9',
      'cpe:/o:redhat:x:9;id',
    ])
      expect(osEcosystem(rhel, cpe), String(cpe)).toBeNull();
    expect([rhel, { id: 'rocky' }, { id: 'ubuntu' }, { id: 'fedora' }, null].map(osFamily)).toEqual([
      'rpm',
      'rpm',
      'dpkg',
      null,
      null,
    ]);
  });
});

describe('dpkg', () => {
  it('lists installed source packages once, by source name and version, `+esm` under Ubuntu Pro', () => {
    const found = parseDpkg(lines('ubuntu-24.04/dpkg-query.txt'), ecosystem('ubuntu', '24.04'), () => true);
    expect(found.map((pkg) => [pkg.ecosystem, pkg.name, pkg.version])).toEqual([
      ['Ubuntu:24.04:LTS', 'adduser', '3.137ubuntu1'],
      ['Ubuntu:24.04:LTS', 'glibc', '2.39-0ubuntu8.3'],
      ['Ubuntu:24.04:LTS', 'openssl', '3.0.13-0ubuntu3.4'],
      ['Ubuntu:Pro:24.04:LTS', 'python-urllib3', '2.0.7-1ubuntu0.1+esm1'],
      ['Ubuntu:24.04:LTS', 'suite-dummy', '1.0'],
    ]);
    // Removed (`rc`) and a name dpkg wouldn't build are left out.
    expect(found.some((pkg) => pkg.name.startsWith('linux') || pkg.name.includes(';'))).toBe(false);
  });

  it('keeps a source package private when any of its installed binaries isn’t the archives’', () => {
    const found = parseDpkg(
      lines('ubuntu-24.04/dpkg-query.txt'),
      ecosystem('ubuntu', '24.04'),
      (binary) => binary !== 'libc-bin' && binary !== 'suite-dummy',
    );
    expect(Object.fromEntries(found.map((pkg) => [pkg.name, pkg.privateSource]))).toEqual({
      adduser: false,
      glibc: true,
      openssl: false,
      'python-urllib3': false,
      'suite-dummy': true,
    });
  });

  it('reads Debian’s', () => {
    const found = parseDpkg(lines('debian-12/dpkg-query.txt'), ecosystem('debian', '12'), () => true);
    expect(found.map((pkg) => `${pkg.ecosystem} ${pkg.name} ${pkg.version}`)).toEqual([
      'Debian:12 nginx 1.22.1-9',
      'Debian:12 openssl 3.0.15-1~deb12u1',
    ]);
  });
});

describe('rpm', () => {
  it('lists each package with its epoch, rpm’s keys left out, another vendor’s private', () => {
    const found = parseRpm(lines('rocky-9/rpm-qa.txt'), ecosystem('rocky', '9.7'));
    expect(found.map((pkg) => `${pkg.name} ${pkg.version} ${pkg.privateSource}`)).toEqual([
      'bash 0:5.1.8-9.el9 false',
      'htop 0:3.3.0-1.el9 true',
      'openssl 1:3.0.7-27.el9 false',
      'openssl-libs 1:3.0.7-27.el9 false',
    ]);
    expect(found.every((pkg) => pkg.ecosystem === 'Rocky Linux:9')).toBe(true);
  });
});

describe('the private filter', () => {
  const pkg = (name: string, privateSource = false): FoundPackage => ({
    ecosystem: 'npm',
    name,
    version: '1.0.0',
    dev: false,
    privateSource,
  });

  it('keeps a package private when its file says so, or when a pattern matches its name, case ignored', () => {
    const isPrivate = privateTest({ patterns: ['@acme/*', 'acme/*', 'internal-tool'], unknown: false });
    expect(isPrivate(pkg('@acme/ui'))).toBe(true);
    expect(isPrivate(pkg('ACME/billing'))).toBe(true);
    expect(isPrivate(pkg('internal-tool'))).toBe(true);
    expect(isPrivate(pkg('internal-tool-2'))).toBe(false);
    expect(isPrivate(pkg('lodash'))).toBe(false);
    expect(isPrivate(pkg('lodash', true))).toBe(true);
    // A pattern's other characters are themselves.
    expect(privateTest({ patterns: ['a.b'], unknown: false })(pkg('axb'))).toBe(false);
  });

  it('matches a pattern of many stars against a long name at once', () => {
    const pattern = `${'*a'.repeat(100)}*b`;
    const started = performance.now();
    expect(privateTest({ patterns: [pattern], unknown: false })(pkg('a'.repeat(214)))).toBe(false);
    expect(performance.now() - started).toBeLessThan(200);
    expect(globMatches('*', '')).toBe(true);
    expect(globMatches('a*b*c', 'axxbyyc')).toBe(true);
    expect(globMatches('a*b*c', 'axxbyy')).toBe(false);
  });

  it('makes every package private while the project file’s monitor key can’t be read', () => {
    expect(privateTest({ patterns: [], unknown: true })(pkg('lodash'))).toBe(true);
  });
});
