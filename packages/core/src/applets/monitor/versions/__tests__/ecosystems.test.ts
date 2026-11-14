import { describe, expect, it } from 'vitest';

import { compareVersions } from '../ecosystems';

// Monitor applet design §4.6 step 6: each ecosystem's own order, so the first fixed version above the installed one
// is the right one. Cases from each scheme's specification: SemVer 2.0.0 §11, PHP's version_compare as Composer uses
// it, PEP 440's examples, and Gem::Version's documented order.

const sorted = (ecosystem: string, versions: string[]) =>
  [...versions].sort((a, b) => compareVersions(ecosystem, a, b) ?? 0);

describe('compareVersions', () => {
  it('orders SemVer for npm, crates.io and Go, pre-releases first and build metadata ignored', () => {
    const order = [
      '1.0.0-alpha',
      '1.0.0-alpha.1',
      '1.0.0-alpha.beta',
      '1.0.0-beta',
      '1.0.0-beta.2',
      '1.0.0-beta.11',
      '1.0.0-rc.1',
      '1.0.0',
      '1.2.10',
      '1.10.0',
    ];
    expect(sorted('npm', [...order].reverse())).toEqual(order);
    expect(compareVersions('npm', '1.0.0+build.5', '1.0.0')).toBe(0);
    expect(compareVersions('Go', 'v0.0.0-20230101000000-abcdef123456', '0.1.0')).toBe(-1);
    expect(compareVersions('crates.io', '0.10.0', '0.9.9')).toBe(1);
  });

  it('orders Packagist as Composer does: dev, alpha, beta, RC, then the release, its patches and a fourth number', () => {
    const order = [
      '7.4.5-dev',
      '7.4.5-alpha1',
      '7.4.5-beta2',
      '7.4.5-RC1',
      '7.4.5',
      '7.4.5-p1',
      'v7.4.5.1',
      '7.5.0',
    ];
    expect(sorted('Packagist', [...order].reverse())).toEqual(order);
    expect(compareVersions('Packagist', '7.4', '7.4.0')).toBe(0);
    expect(compareVersions('Packagist', '6.5.8', '7.0.0')).toBe(-1);
    expect(compareVersions('Packagist', 'dev-main', '1.0.0')).toBeNull();
  });

  it('orders PyPI as PEP 440 does', () => {
    const order = [
      '1.0.dev456',
      '1.0a1',
      '1.0a2.dev456',
      '1.0a12',
      '1.0b2.post345',
      '1.0rc1',
      '1.0',
      '1.0.post456.dev34',
      '1.0.post456',
      '1.1.dev1',
      '2!0.1',
    ];
    expect(sorted('PyPI', [...order].reverse())).toEqual(order);
    expect(compareVersions('PyPI', '2.10', '2.10.0')).toBe(0);
    expect(compareVersions('PyPI', '2.10', '2.10.1')).toBe(-1);
  });

  it('orders RubyGems as Gem::Version does: a letter makes a pre-release', () => {
    expect(sorted('RubyGems', ['1.0', '1.0.a', '0.9', '1.0.b1', '1.1'])).toEqual([
      '0.9',
      '1.0.a',
      '1.0.b1',
      '1.0',
      '1.1',
    ]);
    expect(compareVersions('RubyGems', '1.0.0', '1')).toBe(0);
  });

  it('orders Debian and Ubuntu with dpkg, AlmaLinux and Rocky Linux with rpm', () => {
    expect(compareVersions('Ubuntu:24.04:LTS', '3.0.13-0ubuntu3.4', '3.0.13-0ubuntu3.5')).toBe(-1);
    expect(compareVersions('Debian:12', '1:2.0', '3.0')).toBe(1);
    expect(compareVersions('Ubuntu:Pro:22.04:LTS', '1.0~rc1', '1.0')).toBe(-1);
    expect(compareVersions('Rocky Linux:9', '0:3.0.7-24.el9', '0:3.0.7-25.el9')).toBe(-1);
  });

  it('compares nothing it can’t check: no guess', () => {
    expect(compareVersions('npm', 'latest', '1.0.0')).toBeNull();
    expect(compareVersions('Maven', '1.0', '2.0')).toBeNull();
    expect(compareVersions('Ubuntu:24.04:LTS', 'not a version', '1.0')).toBeNull();
    expect(compareVersions('npm', `1.0.0-${'a'.repeat(200)}`, '1.0.0')).toBeNull();
  });
});
