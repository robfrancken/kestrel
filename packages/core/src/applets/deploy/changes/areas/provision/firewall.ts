import { suiteError, type FirewallRule } from '@suite/contracts';

import { parseSshConnection } from '#core/servers/addresses';
import { liveOf } from '#core/servers/firewall-read';
import { plural, type ProvisionModule } from './module';

// The firewall (deploy Phase 3 plan §3.4, §1.2 item 11, Q6): Phase 2's own `firewall apply`, turned on in the same
// change set (`enable`), behind the firewall's own guard. The rules are the ones ufw has, kept as they are, and the
// ones provisioning needs that no rule covers yet: SSH on the port this session reached, HTTP and HTTPS, over tcp from
// anywhere. With ufw not installed yet, the plan starts from an empty, inactive ufw, as `base` installs it; the run
// plans it again over ufw's real files before its job, and starts it only when the operations are the same.

/** The rules provisioning needs, for sshd's port as this session reached it. */
const needed = (sshPort: number): FirewallRule[] =>
  (
    [
      [sshPort, 'ssh'],
      [80, 'http'],
      [443, 'https'],
    ] as const
  ).map(([port, comment]) => ({ action: 'allow', port, toPort: null, proto: 'tcp', from: 'any', comment }));

/**
 * Whether a rule ufw has lets `port` in over tcp (`limit` does, with its rate): from anywhere for HTTP and HTTPS, which
 * the site's visitors need; from anywhere it allows for SSH, which an admin may keep to some networks (review of #343).
 * The firewall guard proves this machine still gets in either way.
 */
const covers = (rule: FirewallRule, port: number, ssh: boolean): boolean =>
  rule.action !== 'deny' &&
  rule.proto !== 'udp' &&
  (ssh || rule.from === 'any') &&
  (rule.toPort === null ? rule.port === port : rule.port <= port && port <= rule.toPort);

export const firewall: ProvisionModule = {
  check({ facts, firewall: read, server }) {
    const client = parseSshConnection(facts.connection ?? '');
    if (client === null)
      throw suiteError(
        'TOOL_FAILED',
        `Could not tell which port this machine reaches ${server.name} on ($SSH_CONNECTION is empty), so its firewall isn’t planned.`,
      );
    const wanted = needed(client.port);
    // ufw not installed yet, or its rules unread: the area plans from an empty ufw, or refuses rules it can't show.
    const live = read === undefined || read === null ? [] : (liveOf(read)?.rules ?? []);
    const missing = wanted.filter(
      (rule) => !live.some((have) => covers(have, rule.port, rule.port === client.port)),
    );
    return {
      found:
        read === undefined || read === null
          ? 'ufw isn’t installed'
          : `ufw ${read.active ? 'active' : 'inactive'}, ${plural(live.length, 'rule')}`,
      done: read !== undefined && read !== null && read.active && missing.length === 0,
      requests: [{ area: 'firewall', action: 'apply', rules: [...live, ...missing], enable: true }],
    };
  },
};
