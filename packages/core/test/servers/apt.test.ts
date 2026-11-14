import { describe, expect, it } from 'vitest';

import { aptInst, isSecurityOrigin } from '#core/servers/apt';

// apt's simulation as both applets read it (monitor applet design §4.4, §4.9): each `Inst` line names the package, the
// version it has (none for one that comes in new), the version it goes to and where that comes from.

describe('apt’s Inst lines', () => {
  it('reads an upgrade, with the version it has', () => {
    expect(
      aptInst(
        'Inst openssl [3.0.13-0ubuntu3.4] (3.0.13-0ubuntu3.5 Ubuntu:24.04/noble-updates, Ubuntu:24.04/noble-security [amd64])',
      ),
    ).toEqual({
      name: 'openssl',
      from: '3.0.13-0ubuntu3.4',
      to: '3.0.13-0ubuntu3.5',
      origin: 'Ubuntu:24.04/noble-updates, Ubuntu:24.04/noble-security',
    });
  });

  it('reads a package that comes in new, with no version before', () => {
    expect(
      aptInst('Inst linux-image-6.8.0-50-generic (6.8.0-50.51 Ubuntu:24.04/noble-security [amd64])'),
    ).toEqual({
      name: 'linux-image-6.8.0-50-generic',
      from: null,
      to: '6.8.0-50.51',
      origin: 'Ubuntu:24.04/noble-security',
    });
  });

  it('reads nothing from another line', () => {
    for (const line of [
      'Conf openssl (3.0.13-0ubuntu3.5 Ubuntu:24.04/noble-security [amd64])',
      'Remv libfoo1 [1.0]',
      'Inst openssl',
      'NOTE: This is only a simulation!',
    ])
      expect(aptInst(line), line).toBeNull();
  });

  it('tells a security pocket, Ubuntu’s and Debian’s, from the others', () => {
    expect(isSecurityOrigin('Ubuntu:24.04/noble-updates, Ubuntu:24.04/noble-security')).toBe(true);
    expect(isSecurityOrigin('Debian-Security:12/stable-security')).toBe(true);
    expect(isSecurityOrigin('Debian:12.8/stable')).toBe(false);
    expect(isSecurityOrigin('Ubuntu:24.04/noble-updates')).toBe(false);
  });
});
