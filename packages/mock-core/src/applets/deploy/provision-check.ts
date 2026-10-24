import {
  PROVISION_KEYS_MAX,
  sshPublicKeyIssue,
  sshPublicKeyParts,
  type ProvisionCheck,
  type ProvisionLoginKey,
  type ProvisionPrecondition,
  type Server,
} from '@suite/contracts';

import type { MockState } from '#mock-core/runtime/state';
import { hostOf } from './areas-provision';
import { linkedEnvironments, machineOf, serverRecord } from './machine';
import type { FakeHost } from './store';

// deploy.provision.check in the mock (deploy Phase 3 plan §3.1): the fake Server's preconditions, the provisioning
// login's `authorized_keys` lines with their fingerprints (a line with options is listed, never offered), and a
// suggested profile.

/** OpenSSH's SHA256 fingerprint: base64 of the key's SHA-256, without padding. */
async function fingerprintOf(blob: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', new Uint8Array(blob)));
  return `SHA256:${btoa(String.fromCharCode(...digest)).replace(/=+$/, '')}`;
}

async function loginKeys(host: FakeHost): Promise<ProvisionLoginKey[]> {
  const keys: ProvisionLoginKey[] = [];
  for (const line of host.loginKeys) {
    const parts = sshPublicKeyParts(line);
    if (parts === null) continue;
    const offered = sshPublicKeyIssue(line) === null;
    keys.push({
      type: parts.type,
      fingerprint: await fingerprintOf(parts.blob),
      comment: parts.comment,
      offered,
      line: offered ? line : null,
    });
  }
  return keys;
}

const SUPPORTED = (host: FakeHost): boolean =>
  host.os.id === 'ubuntu' && (host.os.version === '24.04' || host.os.version === '26.04');

export function preconditions(server: Server, host: FakeHost, privilege: string): ProvisionPrecondition[] {
  const item = (
    id: ProvisionPrecondition['id'],
    ok: boolean,
    detail: string,
    hint: string,
  ): ProvisionPrecondition => ({ id, status: ok ? 'ok' : 'fail', detail, hint: ok ? null : hint });
  const keyLogin = server.auth !== 'password' && server.auth !== 'keyboardInteractive';
  return [
    item('os', SUPPORTED(host), host.os.pretty, 'Provisioning needs Ubuntu 24.04 or 26.04 LTS.'),
    item(
      'systemd',
      host.systemd,
      host.systemd ? 'systemd is running' : 'systemd isn’t running',
      'Provisioning needs systemd.',
    ),
    item(
      'apt',
      host.apt,
      host.apt ? 'apt-get is installed' : 'apt-get isn’t installed',
      'Provisioning needs apt.',
    ),
    item(
      'privilege',
      privilege === 'root' || privilege === 'sudo',
      privilege === 'root' ? `${server.user} is root` : `${server.user}: ${privilege}`,
      `Add "${server.user} ALL=(ALL) NOPASSWD: ALL" with visudo, or use the root account.`,
    ),
    item(
      'login',
      keyLogin,
      keyLogin ? `${server.user} logs in with a key` : `${server.user} logs in with a password`,
      'Password login turns off. Log in with a key first.',
    ),
  ];
}

/** The PHP versions the Server has and its linked recipes name, else 8.4; its CLI default when it is one of them. */
function suggestedPhp(mock: MockState, serverId: string): { php: string[]; cliDefault: string } {
  const machine = machineOf(mock, serverId);
  const named = [
    ...machine.php.map((p) => p.version),
    ...linkedEnvironments(mock, serverId).flatMap((env) => (env.php === null ? [] : [env.php])),
  ];
  const php = named.length === 0 ? ['8.4'] : [...new Set(named)].sort().slice(-4);
  const current = machine.php.find((p) => p.cliDefault)?.version;
  return { php, cliDefault: current !== undefined && php.includes(current) ? current : php.at(-1)! };
}

/** The offered keys, each once whatever its comment, its first line kept, at most the profile's 20 (review of #315). */
function suggestedKeys(keys: readonly ProvisionLoginKey[]): string[] {
  const first = new Map<string, string>();
  for (const key of keys)
    if (key.line !== null && !first.has(key.fingerprint)) first.set(key.fingerprint, key.line);
  return [...first.values()].slice(0, PROVISION_KEYS_MAX);
}

/** deploy.provision.check. */
export async function provisionCheck(mock: MockState, serverId: string): Promise<ProvisionCheck> {
  const server = serverRecord(mock, serverId);
  const machine = machineOf(mock, serverId);
  const host = hostOf(mock, server);
  const keys = await loginKeys(host);
  const { php, cliDefault } = suggestedPhp(mock, serverId);
  return {
    serverId,
    preconditions: preconditions(server, host, machine.privilege),
    loginKeys: keys,
    profile: host.profile === null ? null : structuredClone(host.profile),
    suggested: {
      version: 1,
      php,
      cliDefault,
      database: 'none',
      redis: false,
      node: { source: 'nodesource', major: 24 },
      deployUser: 'deploy',
      authorizedKeys: suggestedKeys(keys),
      // Q2: root by key only when the provisioning login is root, else root login off.
      rootLogin: server.user === 'root' ? 'keys' : 'no',
      swapMiB: 2048,
      timezone: 'UTC',
      unattendedUpgrades: true,
      fail2ban: false,
    },
    facts: {
      memoryKb: host.memoryKb,
      swapKb: host.swapKb,
      rootFs: host.rootFs,
      timezone: host.timezone,
      ntp: host.ntp,
      sshPort: machine.client.port,
    },
    warnings: [
      ...(host.users.get('deploy')?.sudo === true ? (['deployUserSudo'] as const) : []),
      ...(host.sshd.matchBlocks ? (['sshdMatchBlocks'] as const) : []),
    ],
  };
}
