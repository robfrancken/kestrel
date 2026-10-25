import { describe, expect, it } from 'vitest';

import { PrivateIpv4Schema, SHARE_KEY_PARAMETER } from '@suite/contracts';

import { isPrivateAddress } from '../src';
import { SHARE_KEY_PARAMETER as LISTENER_PARAMETER } from '../src/share/key';

// Where a LAN share may listen (sites Phase 3 plan §3.4): one private IPv4 address the user picked, never 0.0.0.0, a
// public address or IPv6. The router's worker imports no @suite package, so egress keeps its own copies of the
// contract's rule and parameter name; these tests keep them in step.

describe('isPrivateAddress', () => {
  it('accepts the three private IPv4 ranges, edges included', () => {
    for (const address of [
      '192.168.1.5',
      '10.0.0.2',
      '172.20.0.1',
      '10.0.0.0',
      '10.255.255.255',
      '172.16.0.0',
      '172.31.255.255',
      '192.168.0.0',
      '192.168.255.255',
    ])
      expect(isPrivateAddress(address), address).toBe(true);
  });

  it('refuses every other address: the wildcards, public, loopback, link-local and IPv6', () => {
    for (const address of [
      '0.0.0.0',
      '8.8.8.8',
      '::',
      '::1',
      '127.0.0.1',
      '169.254.1.1',
      '100.64.0.1',
      '172.15.255.255',
      '172.32.0.1',
      '192.169.0.1',
      '11.0.0.1',
      '255.255.255.255',
      '::ffff:192.168.1.5',
      'fd00::1',
      'fe80::1',
    ])
      expect(isPrivateAddress(address), address).toBe(false);
  });

  it('refuses anything that is not a plain dotted address', () => {
    for (const address of [
      '',
      'localhost',
      '192.168.1',
      '192.168.1.5.1',
      '192.168.001.5',
      '010.0.0.1',
      ' 192.168.1.5',
      '192.168.1.5 ',
      '192.168.1.5:80',
      '192.168.1.5/24',
      '3232235781',
      '0xc0.168.1.5',
    ])
      expect(isPrivateAddress(address), JSON.stringify(address)).toBe(false);
  });

  it('agrees with the contract’s PrivateIpv4Schema', () => {
    const samples = [
      '192.168.1.5',
      '10.0.0.2',
      '172.20.0.1',
      '172.16.0.0',
      '172.31.255.255',
      '172.15.0.1',
      '172.32.0.1',
      '0.0.0.0',
      '8.8.8.8',
      '127.0.0.1',
      '::',
      '192.168.001.5',
      'localhost',
    ];
    for (const address of samples)
      expect(isPrivateAddress(address), address).toBe(PrivateIpv4Schema.safeParse(address).success);
  });

  it('reads the share key from the contract’s parameter name', () => {
    expect(LISTENER_PARAMETER).toBe(SHARE_KEY_PARAMETER);
  });
});
