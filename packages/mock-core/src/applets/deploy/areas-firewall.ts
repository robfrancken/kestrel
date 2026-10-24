import {
  suiteError,
  type DeployFirewallLockoutData,
  type FirewallRule,
  type ServerChangeRequest,
  type ServerOperation,
} from '@suite/contracts';

import { command, type Planned } from './change-ops';
import type { FakeMachine } from './machine';

// The firewall in the mock (deploy Phase 2 plan §3.5): ufw argv, and the guard that refuses a rule set that drops this
// machine's SSH session (the fake `$SSH_CONNECTION` is 203.0.113.7, port 22).

const ipv4 = (address: string): number | null => {
  const parts = address.split('.').map(Number);
  return parts.length === 4 && parts.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)
    ? parts.reduce((sum, n) => sum * 256 + n, 0)
    : null;
};

/** Whether ufw's rule `from` covers the address (IPv4 only, as the fake client is). */
function covers(from: string, address: string): boolean {
  if (from === 'any') return true;
  const [net = '', bits = '32'] = from.split('/');
  const base = ipv4(net);
  const ip = ipv4(address);
  if (base === null || ip === null) return false;
  const size = 2 ** (32 - Number(bits));
  return Math.floor(base / size) === Math.floor(ip / size);
}

/** §3.5: walks the rules in order, first match wins, default deny; refuses a set that drops this machine's session. */
function guard(rules: readonly FirewallRule[], client: FakeMachine['client']): { restricted: boolean } {
  const match = rules.find(
    (rule) =>
      (rule.proto === 'tcp' || rule.proto === 'any') &&
      client.port >= rule.port &&
      client.port <= (rule.toPort ?? rule.port) &&
      covers(rule.from, client.address),
  );
  if (match === undefined || match.action === 'deny')
    throw suiteError(
      'INVALID_INPUT',
      `These rules would drop this machine’s SSH session (${client.address}, port ${client.port})`,
      {
        hint: `Allow tcp port ${client.port} from ${client.address} first.`,
        data: {
          reason: 'firewallLockout',
          address: client.address,
          port: client.port,
        } satisfies DeployFirewallLockoutData,
      },
    );
  return { restricted: match.from !== 'any' };
}

const ufwArgv = (rule: FirewallRule): string[] => [
  'ufw',
  rule.action,
  ...(rule.proto === 'any' ? [] : ['proto', rule.proto]),
  'from',
  rule.from,
  'to',
  'any',
  'port',
  rule.toPort === null ? String(rule.port) : `${rule.port}:${rule.toPort}`,
  ...(rule.comment === '' ? [] : ['comment', rule.comment]),
];

export function planFirewall(
  machine: FakeMachine,
  request: ServerChangeRequest & { area: 'firewall' },
): Planned {
  const { firewall } = machine;
  if (request.action === 'disable')
    return {
      operations: [command(machine, 'firewall', 'ufw', 'disable')],
      riskClass: 'provision',
      warnings: [],
      serverReaches: [],
      effect: () => {
        firewall.active = false;
      },
    };
  const rules = request.action === 'apply' ? request.rules : firewall.rules;
  const { restricted } = guard(rules, machine.client);
  const operations: ServerOperation[] =
    request.action === 'apply'
      ? [
          ...firewall.rules.map((_, n) =>
            command(machine, 'firewall', 'ufw', '--force', 'delete', String(firewall.rules.length - n)),
          ),
          ...rules.map((rule) => command(machine, 'firewall', ...ufwArgv(rule))),
        ]
      : [command(machine, 'firewall', 'ufw', '--force', 'enable')];
  // Deploy Phase 3 plan §1.2 item 11: the rules and the switch in one guarded change set.
  const enable = request.action === 'apply' && request.enable === true;
  if (enable) operations.push(command(machine, 'firewall', 'ufw', '--force', 'enable'));
  return {
    operations,
    riskClass: 'provision',
    warnings: [
      ...(restricted ? (['sshRestricted'] as const) : []),
      ...(!firewall.active && request.action === 'apply' && !enable ? (['firewallInactive'] as const) : []),
    ],
    serverReaches: [],
    effect: () => {
      if (request.action === 'apply') firewall.rules = structuredClone(rules);
      if (request.action === 'enable' || enable) firewall.active = true;
    },
  };
}
