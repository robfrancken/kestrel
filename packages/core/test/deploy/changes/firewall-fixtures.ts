import { createHash } from 'node:crypto';

import type { FirewallRule } from '@suite/contracts';
import type { SshExecResult, SshSession } from '@suite/ssh';

import { FIREWALL_READ_HEADER } from '#core/applets/deploy/changes/areas/firewall';
import { READ_HEADER } from '#core/applets/deploy/changes/read';
import { PROBE_HEADER } from '#core/servers/probe';

// The firewall tests' Server (deploy Phase 2 plan §3.5): ufw's rule files as ufw writes them (one `### tuple ###` line
// per rule, IPv4 in user.rules and IPv6 in user6.rules), its switches, and the $SSH_CONNECTION the Server sees. A fake
// session answers the probe, the engine's file read and the firewall read by their header lines.

export const sha = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

/** A rule as ufw keeps it: `<action> <proto> <dport> <dst> <sport> <src> [<dapp> <sapp>] <direction>`. */
export const tuple = (fields: string, comment?: string): string =>
  `### tuple ### ${fields}${comment === undefined ? '' : ` comment=${Buffer.from(comment, 'utf8').toString('hex')}`}`;

/** A ufw rule file around its tuples, with the iptables lines ufw writes under each. */
export function rulesFile(...tuples: string[]): string {
  return [
    '*filter',
    ':ufw-user-input - [0:0]',
    '### RULES ###',
    ...tuples.flatMap((line) => ['', line, '-A ufw-user-input -j ACCEPT']),
    '',
    '### END RULES ###',
    'COMMIT',
    '',
  ].join('\n');
}

export const SSH4 = tuple('allow tcp 22 0.0.0.0/0 any 0.0.0.0/0 in', 'ssh');
export const SSH6 = tuple('allow tcp 22 ::/0 any ::/0 in', 'ssh');

export const rule = (patch: Partial<FirewallRule> = {}): FirewallRule => ({
  action: 'allow',
  port: 22,
  toPort: null,
  proto: 'tcp',
  from: 'any',
  comment: 'ssh',
  ...patch,
});

export interface FakeUfw {
  v4: string;
  v6: string;
  enabled: boolean;
  /** IPV6 in /etc/default/ufw. */
  ipv6: 'yes' | 'no';
  /** DEFAULT_INPUT_POLICY in /etc/default/ufw. */
  input: string;
  /** $SSH_CONNECTION as the Server sees it. */
  ssh: string;
  /** Whether ufw is installed. */
  installed: boolean;
  /** Every script the Server ran. */
  scripts: string[];
}

export function fakeUfw(patch: Partial<FakeUfw> = {}): FakeUfw {
  return {
    v4: rulesFile(SSH4),
    v6: rulesFile(SSH6),
    enabled: true,
    ipv6: 'yes',
    input: '"DROP"',
    ssh: '192.168.4.7 51234 10.0.0.5 22',
    installed: true,
    scripts: [],
    ...patch,
  };
}

/** `bash -c '<script>'` as the core sends it. */
export const unwrap = (command: string): string =>
  command.startsWith("bash -c '") ? command.slice("bash -c '".length, -1).replace(/'\\''/g, "'") : command;

const markerOf = (script: string): string => /K='([0-9a-f]{32})'/.exec(script)?.[1] ?? '';

/** The Server's answer to a script it knows, or null. */
export function answer(fake: FakeUfw, script: string): SshExecResult | null {
  const say = (...fields: string[]) => `\u001e${markerOf(script)}\u001f${fields.join('\u001f')}\n`;
  const ok = (stdout: string): SshExecResult => ({ stdout, stderr: '', code: 0 });
  if (script.startsWith(PROBE_HEADER))
    return ok(
      [
        say('os.id', 'ubuntu'),
        say('os.version', '24.04'),
        say('os.pretty', 'Ubuntu 24.04 LTS'),
        say('uid', '1000'),
        say('home', '/home/deploy'),
        say('groups', 'deploy sudo'),
        say('sudo.exit', '0'),
        say('sudo.message', ''),
        ...(fake.installed ? [say('tool', 'ufw', 'ufw 0.36.2')] : []),
      ].join(''),
    );
  if (script.startsWith(READ_HEADER)) return ok('');
  if (script.startsWith(FIREWALL_READ_HEADER)) {
    const file = (name: string, text: string) =>
      say('rules', name, 'file', Buffer.from(text).toString('base64'));
    return ok(
      [
        say('ssh', fake.ssh),
        say('enabled', fake.enabled ? 'yes' : 'no'),
        say('ipv6', fake.ipv6),
        say('input', fake.input),
        file('user.rules', fake.v4),
        file('user6.rules', fake.v6),
      ].join(''),
    );
  }
  return null;
}

/** A session to the fake Server; `extra` answers scripts it doesn't know. */
export function ufwSession(fake: FakeUfw, extra?: (script: string) => SshExecResult | null): SshSession {
  return {
    exec: (command) => {
      const script = unwrap(command);
      fake.scripts.push(script);
      return Promise.resolve(
        answer(fake, script) ?? extra?.(script) ?? { stdout: '', stderr: 'unknown', code: 127 },
      );
    },
    spawn: () => Promise.reject(new Error('not used')),
    close: () => Promise.resolve(),
  };
}
