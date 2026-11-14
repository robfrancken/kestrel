import type { FirewallRule } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { checkGuard } from '#core/applets/deploy/changes/guard';
import { parseSshConnection, sameFrom } from '#core/servers/addresses';

// The firewall's lockout guard (deploy Phase 2 plan §3.5, review focus 2): before a firewall change set exists, the
// rules it leaves must let this machine's SSH session through, from the address and to the port in $SSH_CONNECTION.
// ufw's order, first match wins, and nothing matching is ufw's default incoming policy, deny.

const rule = (patch: Partial<FirewallRule> = {}): FirewallRule => ({
  action: 'allow',
  port: 22,
  toPort: null,
  proto: 'tcp',
  from: 'any',
  comment: '',
  ...patch,
});

const v4 = { address: '192.168.4.7', family: 'ipv4', port: 22 } as const;
const v6 = { address: '2001:db8::7', family: 'ipv6', port: 22 } as const;
const on = { ipv6: true };

const lockout = (run: () => unknown) => {
  try {
    run();
  } catch (error) {
    return error;
  }
  return null;
};

describe('$SSH_CONNECTION', () => {
  it('reads the client address the Server sees and the port sshd answered on', () => {
    expect(parseSshConnection('192.168.4.7 51234 10.0.0.5 22')).toEqual(v4);
    expect(parseSshConnection('2001:db8::7 51234 2001:db8::1 2222')).toEqual({ ...v6, port: 2222 });
  });

  it('reads an IPv4-mapped client as IPv4, and drops an IPv6 zone', () => {
    expect(parseSshConnection('::ffff:192.168.4.7 51234 ::ffff:10.0.0.5 22')).toEqual(v4);
    expect(parseSshConnection('fe80::1%eth0 51234 fe80::2%eth0 22')).toEqual({
      address: 'fe80::1',
      family: 'ipv6',
      port: 22,
    });
  });

  it('is null for anything else', () => {
    for (const value of [
      '',
      '192.168.4.7',
      '192.168.4.7 51234 10.0.0.5',
      '192.168.4.7 51234 10.0.0.5 0',
      '192.168.4.7 51234 10.0.0.5 65536',
      'example.com 51234 10.0.0.5 22',
      '192.168.4.7 51234 10.0.0.5 22 extra',
    ])
      expect(parseSshConnection(value), value).toBeNull();
  });
});

describe('the lockout guard', () => {
  it('passes rules that allow SSH from anywhere', () => {
    expect(checkGuard([rule()], v4, on)).toEqual({ sshRestricted: false });
    expect(checkGuard([rule({ proto: 'any' })], v6, on)).toEqual({ sshRestricted: false });
  });

  it('refuses SSH allowed only from 10.0.0.0/8 when this machine arrives through a bastion at 192.168.4.7', () => {
    const error = lockout(() => checkGuard([rule({ from: '10.0.0.0/8' })], v4, on));
    expect(error).toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'firewallLockout', address: '192.168.4.7', port: 22 },
    });
    expect((error as Error).message).toContain('192.168.4.7');
  });

  it('passes a source range that holds this machine, and warns that it restricts SSH', () => {
    expect(checkGuard([rule({ from: '192.168.4.0/24' })], v4, on)).toEqual({ sshRestricted: true });
    expect(checkGuard([rule({ from: '192.168.4.7' })], v4, on)).toEqual({ sshRestricted: true });
  });

  it('matches IPv6 sources against IPv6 clients only', () => {
    expect(checkGuard([rule({ from: '2001:db8::/32' })], v6, on)).toEqual({ sshRestricted: true });
    expect(
      lockout(() => checkGuard([rule({ from: '2001:db8::/32' })], { ...v6, address: '2001:db9::1' }, on)),
    ).toMatchObject({
      data: { reason: 'firewallLockout' },
    });
    expect(lockout(() => checkGuard([rule({ from: '192.168.4.0/24' })], v6, on))).not.toBeNull();
    expect(lockout(() => checkGuard([rule({ from: '::ffff:192.168.4.7' })], v4, on))).not.toBeNull();
  });

  it('takes the first rule that matches', () => {
    expect(
      lockout(() => checkGuard([rule({ action: 'deny', from: '192.168.4.7' }), rule()], v4, on)),
    ).toMatchObject({
      data: { reason: 'firewallLockout' },
    });
    expect(
      lockout(() => checkGuard([rule({ action: 'deny' }), rule({ from: '192.168.4.7' })], v4, on)),
    ).not.toBeNull();
    expect(checkGuard([rule(), rule({ action: 'deny', from: '192.168.4.7' })], v4, on)).toEqual({
      sshRestricted: false,
    });
  });

  it('walks the rules ufw keeps: a later rule with the same tuple changes the earlier one’s action in place', () => {
    // ufw answers "Rule updated": the deny takes the allow's place (review of #294, B1).
    expect(lockout(() => checkGuard([rule(), rule({ action: 'deny' })], v4, on))).toMatchObject({
      data: { reason: 'firewallLockout' },
    });
    expect(
      lockout(() => checkGuard([rule({ action: 'limit' }), rule({ action: 'deny' })], v6, on)),
    ).not.toBeNull();
    expect(
      lockout(() => checkGuard([rule(), rule({ action: 'deny', from: '0.0.0.0/0' })], v4, on)),
    ).not.toBeNull();
    // Only in its own family: the IPv6 half keeps allowing.
    expect(checkGuard([rule(), rule({ action: 'deny', from: '0.0.0.0/0' })], v6, on)).toEqual({
      sshRestricted: true,
    });
    expect(checkGuard([rule({ action: 'deny' }), rule()], v4, on)).toEqual({ sshRestricted: false });
  });

  it('counts `limit` as allowing, and a deny for others before it as restricting', () => {
    expect(checkGuard([rule({ action: 'limit' })], v4, on)).toEqual({ sshRestricted: false });
    expect(checkGuard([rule({ action: 'deny', from: '203.0.113.0/24' }), rule()], v4, on)).toEqual({
      sshRestricted: true,
    });
  });

  it('refuses when nothing matches: ufw’s default incoming policy is deny', () => {
    expect(lockout(() => checkGuard([], v4, on))).toMatchObject({
      data: { reason: 'firewallLockout', port: 22 },
    });
    expect(lockout(() => checkGuard([rule({ port: 80 }), rule({ port: 443 })], v4, on))).not.toBeNull();
  });

  it('checks the port sshd answered on, not 22', () => {
    const client = { ...v4, port: 2222 };
    expect(lockout(() => checkGuard([rule()], client, on))).toMatchObject({ data: { port: 2222 } });
    expect(checkGuard([rule({ port: 2222 })], client, on)).toEqual({ sshRestricted: false });
    expect(checkGuard([rule({ port: 2000, toPort: 3000 })], client, on)).toEqual({ sshRestricted: false });
    expect(lockout(() => checkGuard([rule({ port: 2222, proto: 'udp' })], client, on))).not.toBeNull();
    expect(checkGuard([rule({ port: 2222, proto: 'any' })], client, on)).toEqual({ sshRestricted: false });
  });

  it('warns when SSH is allowed from all of IPv4 but not from IPv6', () => {
    expect(checkGuard([rule({ from: '0.0.0.0/0' })], v4, on)).toEqual({ sshRestricted: true });
    expect(checkGuard([rule({ from: '0.0.0.0/0' })], v4, { ipv6: false })).toEqual({ sshRestricted: false });
  });

  it('passes anything when nothing filters: the firewall turned off', () => {
    expect(checkGuard(null, v4, on)).toEqual({ sshRestricted: false });
    expect(checkGuard(null, v6, { ipv6: false })).toEqual({ sshRestricted: false });
  });

  it('refuses an IPv6 client when ufw’s IPv6 is off: ufw then drops all IPv6 but loopback', () => {
    expect(lockout(() => checkGuard([rule()], v6, { ipv6: false }))).toMatchObject({
      data: { reason: 'firewallLockout', address: '2001:db8::7' },
    });
  });
});

describe('sources', () => {
  it('compares networks, not their spelling', () => {
    expect(sameFrom('10.0.0.0/8', '10.0.0.0/8')).toBe(true);
    expect(sameFrom('10.0.0.1/8', '10.0.0.0/8')).toBe(true);
    expect(sameFrom('192.168.4.7', '192.168.4.7/32')).toBe(true);
    expect(sameFrom('2001:DB8:0:0::/32', '2001:db8::/32')).toBe(true);
    expect(sameFrom('10.0.0.0/8', '10.0.0.0/16')).toBe(false);
    expect(sameFrom('10.0.0.0/8', '11.0.0.0/8')).toBe(false);
    expect(sameFrom('::ffff:192.168.4.7', '192.168.4.7')).toBe(false);
    expect(sameFrom('any', 'any')).toBe(true);
    expect(sameFrom('any', '0.0.0.0/0')).toBe(false);
  });
});
