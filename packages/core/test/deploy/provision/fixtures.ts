import type { ProvisionProfile, Server, ServerOperation, ServerProbe } from '@suite/contracts';
import type { SshSession } from '@suite/ssh';

import type { PlannedOperation } from '#core/applets/deploy/changes/area';
import type { ProvisionRead } from '#core/applets/deploy/changes/areas/provision/module';
import { stampHeader } from '#core/applets/deploy/changes/header';

// What the provisioning tests share: a Server record, a fresh Ubuntu 24.04's probe and facts, and a profile.

export const KEY =
  'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAILbSUuynPOmzFlTpLTR43DeKPIc8F00BIzTjYIjvpcRk you@laptop';

export const server = {
  id: 'srv1',
  name: 'web-1',
  host: 'web-1.example.com',
  port: 22,
  user: 'root',
  auth: 'agent',
  keyPath: null,
  jumpHosts: [],
  environment: 'staging',
  color: null,
  secretPolicy: 'store',
} as unknown as Server;

export const probe: ServerProbe = {
  os: { id: 'ubuntu', version: '24.04', pretty: 'Ubuntu 24.04.1 LTS' },
  supported: true,
  uptimeSeconds: 100,
  load: [0, 0, 0],
  memory: { totalKb: 2_014_000, availableKb: 1_500_000 },
  disk: { totalKb: 40_000_000, freeKb: 30_000_000 },
  privilege: 'root',
  home: '/root',
  php: [],
  services: [
    { id: 'mysql', installed: false, active: false, version: null },
    { id: 'mariadb', installed: false, active: false, version: null },
    { id: 'postgresql', installed: false, active: false, version: null },
    { id: 'redis', installed: false, active: false, version: null },
  ],
  tools: { nginx: null, supervisor: null, certbot: null, ufw: '0.36.2' },
  probedAt: '2026-10-25T09:00:00.000Z',
};

/** A fresh cloud image's: its standard packages, no swap, UTC with NTP. */
export function facts(patch: Partial<ProvisionRead> = {}): ProvisionRead {
  return {
    systemd: true,
    apt: true,
    swapKb: 0,
    rootFs: 'ext4',
    timezone: 'Etc/UTC',
    ntp: true,
    zoneKnown: true,
    connection: '192.168.4.7 51234 10.0.0.5 22',
    packages: new Set(['curl', 'git', 'ca-certificates', 'ufw', 'software-properties-common']),
    units: new Map(),
    users: new Map([
      [
        'root',
        { uid: 0, groups: ['root'], nopasswd: false, admin: false, primaryGroup: 'root', shell: '/bin/bash' },
      ],
    ]),
    existingGroups: new Set(['root']),
    wwwOwner: 'root',
    wwwLink: false,
    sshdMatch: false,
    sshd: new Map(),
    composer: null,
    nodeMajor: null,
    ...patch,
  };
}

export const profile: ProvisionProfile = {
  version: 1,
  php: ['8.4'],
  cliDefault: '8.4',
  database: 'none',
  redis: false,
  node: { source: 'nodesource', major: 24 },
  deployUser: 'deploy',
  authorizedKeys: [KEY],
  rootLogin: 'keys',
  swapMiB: 2048,
  timezone: 'UTC',
  unattendedUpgrades: true,
  fail2ban: false,
};

/** Planned operations as a new change set shows them (every file new), so checkOperations and the job take them. */
export const asOperations = (operations: readonly PlannedOperation[]): ServerOperation[] =>
  operations.map((op): ServerOperation => {
    if (op.kind === 'file')
      return {
        kind: 'file',
        path: op.path,
        owner: op.owner,
        group: op.group,
        mode: op.mode,
        before: null,
        beforeHash: null,
        after: op.body === null ? null : stampHeader(op.path, op.body, null),
        diff: '',
        drift: 'missing',
      };
    if (op.kind === 'command') return { ...op, sudo: false };
    return op;
  });

/** Each planned operation in a word: `file <path>`, a command's argv, or `packages`. */
export const described = (operations: readonly PlannedOperation[]): string[] =>
  operations.map((op) =>
    op.kind === 'command' ? op.argv.join(' ') : op.kind === 'file' ? `file ${op.path}` : op.kind,
  );

/** A session whose every script answers `$SSH_CONNECTION` as `connection`, framed with the script's marker. */
export function connectionSession(connection: string | null, scripts: string[] = []): SshSession {
  return {
    exec: (command) => {
      scripts.push(command);
      const marker =
        /K='\\''([0-9a-f]{32})'\\''/.exec(command)?.[1] ?? /K='([0-9a-f]{32})'/.exec(command)?.[1] ?? '';
      const stdout = connection === null ? '' : `\u001e${marker}\u001fconn\u001f${connection}\n`;
      return Promise.resolve({ stdout, stderr: '', code: 0 });
    },
    spawn: () => Promise.reject(new Error('not used')),
    close: () => Promise.resolve(),
  };
}
