import type { FirewallRule } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { emptyFirewallRead, firewall as firewallArea } from '#core/applets/deploy/changes/areas/firewall';
import { PROVISION_MODULE_CHECKS } from '#core/applets/deploy/changes/areas/provision';
import type { ModuleInput } from '#core/applets/deploy/changes/areas/provision/module';
import { parseSshConnection } from '#core/servers/addresses';
import { parseFirewallRead, type FirewallRead } from '#core/servers/firewall-read';
import { rulesFile, SSH4, SSH6, tuple } from '../changes/firewall-fixtures';
import { facts, probe, profile, server } from './fixtures';

// The firewall (deploy Phase 3 plan §3.4, §1.2 item 11, Q6): Phase 2's own `firewall apply`, with the rules ufw has and
// the ones provisioning needs (SSH on the port this session reached, 80 and 443 over tcp), turned on in the same change
// set, behind the firewall's own guard. On a Server without ufw yet, it is planned from an empty, inactive ufw, the
// one `base` installs.

const say = (marker: string, ...fields: string[]) => `\u001e${marker}\u001f${fields.join('\u001f')}\n`;

/** ufw as the firewall area reads it. */
function ufw(v4: string, v6: string, enabled: boolean, ssh = '192.168.4.7 51234 10.0.0.5 22'): FirewallRead {
  const m = 'f'.repeat(32);
  const file = (name: string, text: string) =>
    say(m, 'rules', name, 'file', Buffer.from(text).toString('base64'));
  return parseFirewallRead(
    [
      say(m, 'ssh', ssh),
      say(m, 'enabled', enabled ? 'yes' : 'no'),
      say(m, 'ipv6', 'yes'),
      say(m, 'input', '"DROP"'),
      file('user.rules', v4),
      file('user6.rules', v6),
    ].join(''),
    m,
  );
}

const rule = (port: number, comment: string, patch: Partial<FirewallRule> = {}): FirewallRule => ({
  action: 'allow',
  port,
  toPort: null,
  proto: 'tcp',
  from: 'any',
  comment,
  ...patch,
});
const NEEDED = [rule(22, 'ssh'), rule(80, 'http'), rule(443, 'https')];

const check = (input: Partial<ModuleInput> = {}) =>
  PROVISION_MODULE_CHECKS.firewall!.check({
    server,
    probe,
    profile,
    facts: facts(),
    live: new Map(),
    ...input,
  });

describe('the firewall module', () => {
  it('turns ufw on with SSH, HTTP and HTTPS when it isn’t installed yet', () => {
    expect(check({ firewall: null })).toMatchObject({
      done: false,
      found: 'ufw isn’t installed',
      requests: [{ area: 'firewall', action: 'apply', rules: NEEDED, enable: true }],
    });
  });

  it('keeps the rules ufw has and adds only the missing ones, for the port this session reached', () => {
    const read = ufw(rulesFile(SSH4), rulesFile(SSH6), false, '192.168.4.7 51234 10.0.0.5 2222');
    const found = check({ firewall: read, facts: facts({ connection: '192.168.4.7 51234 10.0.0.5 2222' }) });
    expect(found).toMatchObject({ done: false, found: 'ufw inactive, 1 rule' });
    expect(found?.requests).toEqual([
      {
        area: 'firewall',
        action: 'apply',
        rules: [rule(22, 'ssh'), rule(2222, 'ssh'), rule(80, 'http'), rule(443, 'https')],
        enable: true,
      },
    ]);
  });

  it('is done when ufw is on and lets SSH, HTTP and HTTPS in, by any rule that does', () => {
    const all = [
      tuple('limit tcp 22 0.0.0.0/0 any 0.0.0.0/0 in', 'ssh'),
      tuple('allow tcp 80:443 0.0.0.0/0 any 0.0.0.0/0 in', 'web'),
    ];
    const all6 = [
      tuple('limit tcp 22 ::/0 any ::/0 in', 'ssh'),
      tuple('allow tcp 80:443 ::/0 any ::/0 in', 'web'),
    ];
    expect(check({ firewall: ufw(rulesFile(...all), rulesFile(...all6), true) })).toMatchObject({
      done: true,
      found: 'ufw active, 2 rules',
    });
    // Off isn't enough.
    expect(check({ firewall: ufw(rulesFile(...all), rulesFile(...all6), false) })?.done).toBe(false);
  });

  // Review of #343 (B2): SSH allowed only from an office network stays so; the guard proves this session gets in.
  it('keeps SSH as narrow as the admin made it, and opens only HTTP and HTTPS to everyone', () => {
    const office = [tuple('allow tcp 22 0.0.0.0/0 any 203.0.113.0/24 in', 'office')];
    const found = check({ firewall: ufw(rulesFile(...office), rulesFile(), true) });
    expect(found?.done).toBe(false);
    const rules = (found?.requests[0] as { rules: FirewallRule[] }).rules;
    expect(rules).toEqual([
      rule(22, 'office', { from: '203.0.113.0/24' }),
      rule(80, 'http'),
      rule(443, 'https'),
    ]);
    // HTTP from one network only isn't HTTP for the site's visitors: 80 is added from anywhere.
    const web = [...office, tuple('allow tcp 80 0.0.0.0/0 any 203.0.113.0/24 in', 'office web')];
    const rulesWeb = (
      check({ firewall: ufw(rulesFile(...web), rulesFile(), true) })?.requests[0] as {
        rules: FirewallRule[];
      }
    ).rules;
    expect(rulesWeb.filter((r) => r.port === 80).map((r) => r.from)).toEqual(['203.0.113.0/24', 'any']);
  });

  it('plans from an empty ufw the same operations as from the one base installs', () => {
    const client = parseSshConnection('192.168.4.7 51234 10.0.0.5 22')!;
    const request = { area: 'firewall', action: 'apply', rules: NEEDED, enable: true } as const;
    const planWith = (read: FirewallRead) =>
      firewallArea.plan({
        request,
        server,
        probe,
        privilege: 'root',
        environment: null,
        appUser: null,
        live: new Map(),
        inspected: read,
      }).operations;
    const fresh = planWith(ufw(rulesFile(), rulesFile(), false));
    expect(planWith(emptyFirewallRead(client))).toEqual(fresh);
    expect(fresh.at(-1)).toMatchObject({ argv: ['ufw', '--force', 'enable'] });
  });

  it('can’t tell which port to keep without this session’s address', () => {
    expect(() => check({ firewall: null, facts: facts({ connection: null }) })).toThrow(
      expect.objectContaining({ code: 'TOOL_FAILED' }),
    );
  });
});
