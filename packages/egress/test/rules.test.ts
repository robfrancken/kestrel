import type { EgressProtocol, EgressPurpose } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { RuleSet, normalizeHost, ruleCovers, type AllowRule } from '../src/rules';

// Rule matching (suite principles §3.2): exact hosts, case-insensitive, IPv6 brackets stripped, no wildcards.

const purpose = (id = 'c1'): EgressPurpose => ({
  applet: 'database',
  reason: 'database',
  source: { kind: 'connection', id },
});
const rule = (overrides: Partial<AllowRule> = {}): AllowRule => ({
  host: 'db.example.com',
  port: 5432,
  protocol: 'tcp',
  purpose: purpose(),
  ...overrides,
});
const at = new Date('2026-10-14T12:00:00.000Z');
const target = (host: string, port = 5432, protocol: EgressProtocol = 'tcp') => ({ host, port, protocol });

const covered = (rules: AllowRule[], wanted: ReturnType<typeof target>, now = at): boolean => {
  const set = new RuleSet();
  for (const r of rules) set.add(r);
  return set.find(wanted, now) !== null;
};

describe('normalizeHost', () => {
  it('lowercases and strips IPv6 brackets', () => {
    expect(normalizeHost('DB.Example.COM')).toBe('db.example.com');
    expect(normalizeHost('[2001:DB8::1]')).toBe('2001:db8::1');
    expect(normalizeHost('  db.example.com ')).toBe('db.example.com');
  });
});

describe('ruleCovers', () => {
  it('matches one rule against one target, as the rule set does', () => {
    expect(
      ruleCovers({ host: 'DB.example.com', port: 5432, protocol: 'tls' }, target('db.example.com')),
    ).toBe(true);
    expect(ruleCovers({ host: 'db.example.com', protocol: 'tcp' }, target('db.example.com', 1))).toBe(true);
    expect(ruleCovers({ host: 'db.example.com', protocol: 'https' }, target('db.example.com'))).toBe(false);
    expect(ruleCovers({ host: 'example.com', protocol: 'tcp' }, target('db.example.com'))).toBe(false);
  });
});

describe('RuleSet matching', () => {
  it('compares hosts case-insensitively', () => {
    expect(covered([rule({ host: 'DB.Example.com' })], target('db.example.COM'))).toBe(true);
  });

  it('strips IPv6 brackets on both sides', () => {
    expect(covered([rule({ host: '[2001:db8::1]' })], target('2001:db8::1'))).toBe(true);
    expect(covered([rule({ host: '2001:db8::1' })], target('[2001:DB8::1]'))).toBe(true);
  });

  it('has no wildcards and no subdomain matching', () => {
    expect(covered([rule({ host: '*.example.com' })], target('a.example.com'))).toBe(false);
    expect(covered([rule({ host: 'example.com' })], target('a.example.com'))).toBe(false);
    expect(covered([rule({ host: 'example.com' })], target('example.com.evil.test'))).toBe(false);
  });

  it('matches only its port, or any port without one', () => {
    expect(covered([rule()], target('db.example.com', 5433))).toBe(false);
    const anyPort: AllowRule = { host: 'db.example.com', protocol: 'tcp', purpose: purpose() };
    expect(covered([anyPort], target('db.example.com', 5433))).toBe(true);
  });

  it('covers raw sockets with tcp, ssh and tls rules, connectTls with tls rules, fetch with https rules', () => {
    const cases: [EgressProtocol, EgressProtocol, boolean][] = [
      ['tcp', 'tcp', true],
      ['tcp', 'ssh', true],
      ['tcp', 'tls', false],
      ['tcp', 'https', false],
      ['ssh', 'tcp', true],
      ['ssh', 'ssh', true],
      ['ssh', 'tls', false],
      ['tls', 'tcp', true],
      ['tls', 'ssh', true],
      ['tls', 'tls', true],
      ['tls', 'https', false],
      ['https', 'https', true],
      ['https', 'tcp', false],
      ['https', 'tls', false],
    ];
    for (const [ruleProtocol, wanted, expected] of cases) {
      expect(
        covered([rule({ protocol: ruleProtocol })], target('db.example.com', 5432, wanted)),
        `${ruleProtocol} rule, ${wanted} request`,
      ).toBe(expected);
    }
  });

  it('drops a rule once its expiresAt has passed', () => {
    const set = new RuleSet();
    set.add(rule({ expiresAt: '2026-10-14T12:00:01.000Z' }));
    expect(set.find(target('db.example.com'), at)).not.toBeNull();
    expect(set.find(target('db.example.com'), new Date('2026-10-14T12:00:01.000Z'))).toBeNull();
    // Dropped, not just skipped: a clock that goes back doesn't revive it.
    expect(set.find(target('db.example.com'), at)).toBeNull();
  });

  it('revokes one rule through the handle add returns', () => {
    const set = new RuleSet();
    const revoke = set.add(rule());
    revoke();
    expect(set.find(target('db.example.com'), at)).toBeNull();
  });

  it("replaces and revokes an owner's rules without touching another owner's rule for the same host", () => {
    const set = new RuleSet();
    set.add(rule({ purpose: purpose('other') }));
    set.replaceOwner({ kind: 'connection', id: 'c1' }, [rule(), rule({ host: 'replica.example.com' })]);
    set.replaceOwner({ kind: 'connection', id: 'c1' }, [rule({ host: 'new.example.com' })]);
    expect(set.find(target('replica.example.com'), at)).toBeNull();
    expect(set.find(target('new.example.com'), at)?.purpose.source).toEqual({ kind: 'connection', id: 'c1' });
    set.revokeOwner({ kind: 'connection', id: 'c1' });
    expect(set.find(target('new.example.com'), at)).toBeNull();
    expect(set.find(target('db.example.com'), at)?.purpose.source).toEqual({
      kind: 'connection',
      id: 'other',
    });
  });

  it("replaces only what replaceOwner registered: an owner's one-off rule stays until it's revoked", () => {
    const set = new RuleSet();
    const owner = { kind: 'connection', id: 'c1' } as const;
    const oneOff = set.add(rule({ host: 'test.example.com' }));
    set.replaceOwner(owner, [rule()]);
    set.replaceOwner(owner, [rule({ host: 'new.example.com' })]);
    expect(set.find(target('test.example.com'), at)).not.toBeNull();
    oneOff();
    expect(set.find(target('test.example.com'), at)).toBeNull();
    set.add(rule({ host: 'again.example.com' }));
    set.revokeOwner(owner);
    expect(set.find(target('again.example.com'), at)).toBeNull();
    expect(set.find(target('new.example.com'), at)).toBeNull();
  });

  it('tells whether a given owner still has a rule for a host', () => {
    const set = new RuleSet();
    set.add(rule({ purpose: purpose('other') }));
    expect(set.coversFor(target('db.example.com'), { kind: 'connection', id: 'other' }, at)).toBe(true);
    expect(set.coversFor(target('db.example.com'), { kind: 'connection', id: 'c1' }, at)).toBe(false);
  });
});
