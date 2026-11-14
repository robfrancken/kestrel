import { describe, expect, it } from 'vitest';

import {
  APT_PACKAGE_PATTERN,
  MONITOR_PINNED_VERSION_PATTERN,
  MONITOR_RPM_ARCH_PATTERN,
  MONITOR_RPM_VERSION_PATTERN,
  MonitorChangeDetailSchema,
  RPM_PACKAGE_PATTERN,
  UpdatesSelectionSchema,
} from '#contracts/index';

// 2.70.0 (server observability, item 6): updates on the RHEL family through dnf. Packages go by RPM's names, and a
// plan pins each to its NEVRA (`name-[epoch:]version-release.arch`) from `dnf check-update`. apt's own patterns stay as
// they were: the core checks each name against its Server's package manager.

const updates = (packages: unknown[]) =>
  MonitorChangeDetailSchema.safeParse({ area: 'updates', packages, refreshedAt: '2026-11-14T10:00:00.000Z' });

describe('dnf updates (2.70.0)', () => {
  it('names RPM packages, capitals and underscores among them, and every apt name, but nothing a shell could read', () => {
    for (const name of [
      'NetworkManager',
      'perl-Text-Tabs+Wrap',
      'python3.11',
      'glibc-langpack-en',
      'libstdc++',
    ])
      expect(RPM_PACKAGE_PATTERN.test(name), name).toBe(true);
    for (const name of ['-rf', 'a;b', 'a b', '$(id)', 'a/b', '', 'x'.repeat(129)])
      expect(RPM_PACKAGE_PATTERN.test(name), name).toBe(false);
    for (const name of ['openssl', 'libssl3t64', 'linux-image-6.8.0-49-generic', 'g++'])
      expect(APT_PACKAGE_PATTERN.test(name) && RPM_PACKAGE_PATTERN.test(name), name).toBe(true);
    expect(UpdatesSelectionSchema.safeParse(['NetworkManager', 'openssl']).success).toBe(true);
    expect(APT_PACKAGE_PATTERN.test('NetworkManager')).toBe(false);
  });

  it('pins an RPM [epoch:]version-release and its arch; apt’s version pattern is unchanged', () => {
    for (const version of [
      '3.0.7-27.el9',
      '1:2.4.57-11.el9_4.1',
      '6.1.0~rc1-2.fc40',
      '1.2^20240101git-3.el9',
    ])
      expect(MONITOR_RPM_VERSION_PATTERN.test(version), version).toBe(true);
    for (const version of ['3.0.7', '1:2:3-4', '3.0.7-27-el9', '-1.0-1', '1.0-1;id', 'a b-1'])
      expect(MONITOR_RPM_VERSION_PATTERN.test(version), version).toBe(false);
    expect(MONITOR_PINNED_VERSION_PATTERN.test('2.4.57-11.el9_4.1')).toBe(false);
    for (const arch of ['x86_64', 'noarch', 'aarch64', 'i686'])
      expect(MONITOR_RPM_ARCH_PATTERN.test(arch)).toBe(true);
    for (const arch of ['', 'x86-64', 'x86_64;id'])
      expect(MONITOR_RPM_ARCH_PATTERN.test(arch), arch).toBe(false);
  });

  it('plans RPM packages with their arch, and apt’s as before, without one', () => {
    const rpm = {
      name: 'httpd',
      from: '2.4.57-11.el9_4',
      to: '2.4.57-11.el9_4.1',
      security: true,
      arch: 'x86_64',
    };
    const apt = { name: 'openssl', from: '3.0.13-0ubuntu3.4', to: '3.0.13-0ubuntu3.5', security: true };
    expect(
      updates([rpm, { ...rpm, name: 'kernel', from: null, to: '5.14.0-427.13.1.el9_4' }, apt]).success,
    ).toBe(true);
    expect(updates([{ ...apt, arch: null }]).success).toBe(true);
    expect(updates([{ ...rpm, arch: 'x86 64' }]).success).toBe(false);
    expect(updates([{ ...rpm, to: '2.4.57;id' }]).success).toBe(false);
    expect(updates([{ ...rpm, name: '-x' }]).success).toBe(false);
  });
});
