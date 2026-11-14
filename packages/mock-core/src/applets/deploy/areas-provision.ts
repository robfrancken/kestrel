import { brand } from '@suite/brand';
import type { ProvisionStepRequest, Server, ServerOperation } from '@suite/contracts';

import type { MockState } from '#mock-core/runtime/state';
import { command, fileOp, fileWarnings, writeFiles, type Planned } from './change-ops';
import type { FakeMachine } from './machine';
import { refusal } from './refusals';
import { deployStore, type FakeHost } from './store';
import type { Rendered } from './templates';

// The `provision` area's steps in the mock (deploy Phase 3 plan §3.4): each one change set of packages, argv
// commands and managed files, as the core's areas/provision modules plan them, and what applying it changes on the
// fake Server. sshd's steps keep keys in root's /etc/ssh/<exe>-keys and win over cloud-init's drop-in by sorting
// first; their jobs wait for fresh sessions (§3.5).

const exe = brand.executableName;

export const PROVISION_PATHS = {
  keysDir: `/etc/ssh/${exe}-keys`,
  keysDropIn: `/etc/ssh/sshd_config.d/00-${exe}-keys.conf`,
  hardening: `/etc/ssh/sshd_config.d/00-${exe}-hardening.conf`,
  swapUnit: `/etc/systemd/system/${exe}-swap.service`,
  swapFile: `/var/lib/${exe}/swapfile`,
  autoUpgrades: `/etc/apt/apt.conf.d/${exe}-auto-upgrades`,
  nodeSource: `/etc/apt/sources.list.d/${exe}-nodesource.sources`,
  profile: `/etc/${exe}/provision.conf`,
  staging: `/var/lib/${exe}/provision`,
} as const;

export const BASE_PACKAGES = [
  'curl',
  'git',
  'unzip',
  'acl',
  'ca-certificates',
  'ufw',
  'software-properties-common',
];

const ARCHIVE = ['archive.ubuntu.com', 'security.ubuntu.com'];

/** A fresh Ubuntu 24.04 cloud server, reached as `server.user`: its standard packages, password login on, no swap. */
export function freshHost(server: Server): FakeHost {
  return {
    os: { id: 'ubuntu', version: '24.04', pretty: 'Ubuntu 24.04.1 LTS' },
    systemd: true,
    apt: true,
    packages: new Set([
      'openssh-server',
      'ca-certificates',
      'curl',
      'git',
      'ufw',
      'software-properties-common',
    ]),
    users: new Map([
      ['root', { uid: 0, sudo: true }],
      ...(server.user === 'root' ? [] : [[server.user, { uid: 1000, sudo: true }] as const]),
    ]),
    wwwOwner: 'root',
    keys: new Map(),
    sshd: { passwordLogin: true, rootLogin: 'yes', matchBlocks: false },
    swapKb: 0,
    memoryKb: 2_014_000,
    rootFs: 'ext4',
    timezone: 'Etc/UTC',
    ntp: true,
    composer: false,
    nodeMajor: null,
    loginKeys: [
      'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAILbSUuynPOmzFlTpLTR43DeKPIc8F00BIzTjYIjvpcRk you@this-laptop',
      'from="10.0.0.0/8" ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGEDq2YwdpoRK1h056y8Ht/n9Ws4/heeS0NPElT0W3Rw ci',
      // The first key again, with another comment: offered, but suggested once.
      'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAILbSUuynPOmzFlTpLTR43DeKPIc8F00BIzTjYIjvpcRk you@old-name',
    ],
    profile: null,
    lockout: false,
    monitorAccess: null,
  };
}

/** The fake Server's provisioning facts: a fresh Ubuntu until the scenario or a run says otherwise. */
export function hostOf(mock: MockState, server: Server): FakeHost {
  const { hosts } = deployStore(mock);
  let host = hosts.get(server.id);
  if (!host) {
    host = freshHost(server);
    hosts.set(server.id, host);
  }
  return host;
}

const file = (path: string, body: string): Rendered => ({ path, body, area: 'provision', mode: '0644' });

/** Packages, then commands, as a step installs them; already-installed packages are listed too (§2 choice 4). */
function packageStep(
  machine: FakeMachine,
  host: FakeHost,
  install: string[],
  enable: string | null,
): Planned {
  return {
    operations: [
      { kind: 'packages', install, remove: [], sources: [] },
      ...(enable === null ? [] : [command(machine, 'enable', 'systemctl', 'enable', '--now', enable)]),
    ],
    riskClass: 'provision',
    warnings: ['packagesStay'],
    serverReaches: ARCHIVE,
    effect: () => {
      for (const name of install) host.packages.add(name);
    },
  };
}

/** A step's change set: what it writes, and the commands around its files, in the order the job runs them. */
async function withFiles(
  machine: FakeMachine,
  server: Server,
  host: FakeHost,
  input: {
    before?: ServerOperation[];
    packages?: string[];
    files: Rendered[];
    after?: ServerOperation[];
    reaches?: string[];
    riskClass?: Planned['riskClass'];
    effect: () => void;
  },
): Promise<Planned> {
  const files = await Promise.all(input.files.map((rendered) => fileOp(machine, rendered, null)));
  const operations: ServerOperation[] = [
    ...(input.packages === undefined
      ? []
      : [{ kind: 'packages' as const, install: input.packages, remove: [], sources: [] }]),
    ...(input.before ?? []),
    ...files,
    ...(input.after ?? []),
  ];
  return {
    operations,
    riskClass: input.riskClass ?? 'provision',
    warnings: [
      ...fileWarnings(files, machine, server).filter((w) => w !== 'appUserSudo'),
      ...(input.packages === undefined ? [] : (['packagesStay'] as const)),
    ],
    serverReaches: input.reaches ?? [],
    effect: () => {
      writeFiles(machine, input.files, null);
      for (const name of input.packages ?? []) host.packages.add(name);
      input.effect();
    },
  };
}

/** The deploy user's keys file and the drop-in that points sshd at it. */
export const userFiles = (user: string, keys: readonly string[]): Rendered[] => [
  file(`${PROVISION_PATHS.keysDir}/${user}`, `${keys.join('\n')}\n`),
  file(
    PROVISION_PATHS.keysDropIn,
    `AuthorizedKeysFile .ssh/authorized_keys .ssh/authorized_keys2 ${PROVISION_PATHS.keysDir}/%u\n`,
  ),
];

export const hardeningFile = (rootLogin: 'keys' | 'no'): Rendered =>
  file(
    PROVISION_PATHS.hardening,
    `PasswordAuthentication no\nKbdInteractiveAuthentication no\nPermitRootLogin ${rootLogin === 'keys' ? 'prohibit-password' : 'no'}\n`,
  );

export const upgradesFile = (origins: readonly string[]): Rendered =>
  file(
    PROVISION_PATHS.autoUpgrades,
    [
      'APT::Periodic::Update-Package-Lists "1";',
      'APT::Periodic::Unattended-Upgrade "1";',
      ...(origins.includes('ondrejPhp')
        ? ['Unattended-Upgrade::Origins-Pattern:: "origin=LP-PPA-ondrej-php";']
        : []),
      ...(origins.includes('nodesource')
        ? ['Unattended-Upgrade::Origins-Pattern:: "site=deb.nodesource.com";']
        : []),
      '',
    ].join('\n'),
  );

export const profileFile = (profile: unknown): Rendered =>
  file(PROVISION_PATHS.profile, `${JSON.stringify(profile, null, 2)}\n`);

const sshd = (machine: FakeMachine): ServerOperation[] => [
  command(machine, 'validate', 'sshd', '-t'),
  command(machine, 'reload', 'systemctl', 'reload', 'ssh'),
];

/** One provisioning step's change set on the fake Server. */
export async function planProvisionStep(
  mock: MockState,
  server: Server,
  machine: FakeMachine,
  request: ProvisionStepRequest,
): Promise<Planned> {
  const host = hostOf(mock, server);
  switch (request.step) {
    case 'base':
      return packageStep(machine, host, BASE_PACKAGES, null);
    case 'nginx':
      return packageStep(machine, host, ['nginx'], 'nginx');
    case 'supervisor':
      return packageStep(machine, host, ['supervisor'], 'supervisor');
    case 'certbot':
      return packageStep(machine, host, ['certbot'], null);
    case 'fail2ban':
      return packageStep(machine, host, ['fail2ban'], 'fail2ban');
    case 'composer': {
      const setup = `${PROVISION_PATHS.staging}/composer-setup.php`;
      const sig = `${PROVISION_PATHS.staging}/installer.sig`;
      const curl = (to: string, url: string) =>
        command(
          machine,
          'install',
          'curl',
          '-fsSL',
          '--proto',
          '=https',
          '--tlsv1.2',
          '--max-time',
          '120',
          '-o',
          to,
          url,
        );
      return {
        operations: [
          command(machine, 'install', 'install', '-d', '-m', '0700', '--', PROVISION_PATHS.staging),
          curl(setup, 'https://getcomposer.org/installer'),
          curl(sig, 'https://composer.github.io/installer.sig'),
          command(
            machine,
            'validate',
            'php',
            '-r',
            'exit(hash_file("sha384", $argv[1]) === trim(file_get_contents($argv[2])) ? 0 : 1);',
            '--',
            setup,
            sig,
          ),
          command(
            machine,
            'install',
            'php',
            setup,
            '--quiet',
            '--install-dir=/usr/local/bin',
            '--filename=composer',
          ),
          command(machine, 'other', 'rm', '-f', '--', setup, sig),
        ],
        riskClass: 'provision',
        warnings: [],
        serverReaches: ['getcomposer.org', 'composer.github.io'],
        effect: () => {
          host.composer = true;
        },
      };
    }
    case 'user': {
      const { user, keys } = request;
      const known = host.users.get(user);
      return withFiles(machine, server, host, {
        before: [
          ...(known
            ? []
            : [
                command(
                  machine,
                  'other',
                  'useradd',
                  '--create-home',
                  '--user-group',
                  '--shell',
                  '/bin/bash',
                  '--',
                  user,
                ),
              ]),
          ...(host.wwwOwner === user
            ? []
            : [
                command(
                  machine,
                  'install',
                  'install',
                  '-d',
                  '-o',
                  user,
                  '-g',
                  user,
                  '-m',
                  '0755',
                  '--',
                  '/var/www',
                ),
              ]),
          command(machine, 'install', 'install', '-d', '-m', '0755', '--', PROVISION_PATHS.keysDir),
        ],
        files: userFiles(user, keys),
        after: sshd(machine),
        effect: () => {
          if (!host.users.has(user)) host.users.set(user, { uid: 1001, sudo: false });
          host.wwwOwner = user;
          host.keys.set(user, [...keys]);
        },
      });
    }
    case 'ssh':
      return withFiles(machine, server, host, {
        files: [hardeningFile(request.rootLogin)],
        after: sshd(machine),
        effect: () => {
          host.sshd.passwordLogin = false;
          host.sshd.rootLogin = request.rootLogin === 'keys' ? 'prohibit-password' : 'no';
        },
      });
    case 'swap': {
      if (host.rootFs === 'btrfs')
        throw refusal('INVALID_INPUT', 'swapUnsupported', `${server.name}’s btrfs can’t hold a swap file`);
      const swap = PROVISION_PATHS.swapFile;
      const unit = `${exe}-swap.service`;
      return withFiles(machine, server, host, {
        files: [
          file(
            PROVISION_PATHS.swapUnit,
            `[Unit]\nDescription=Swap file\n\n[Service]\nType=oneshot\nRemainAfterExit=yes\nExecStart=/sbin/swapon ${swap}\nExecStop=/sbin/swapoff ${swap}\n\n[Install]\nWantedBy=swap.target\n`,
          ),
        ],
        after: [
          command(machine, 'other', 'install', '-m', '0600', '--', '/dev/null', swap),
          command(machine, 'other', 'fallocate', '-l', `${request.mib}MiB`, '--', swap),
          command(machine, 'other', 'mkswap', '--', swap),
          command(machine, 'other', 'systemctl', 'daemon-reload'),
          command(machine, 'enable', 'systemctl', 'enable', '--now', unit),
        ],
        effect: () => {
          host.swapKb = request.mib * 1024;
        },
      });
    }
    case 'time':
      return {
        operations: [
          command(machine, 'other', 'timedatectl', 'set-timezone', request.timezone),
          command(machine, 'other', 'timedatectl', 'set-ntp', 'true'),
        ],
        riskClass: 'provision',
        warnings: [],
        serverReaches: ['ntp.ubuntu.com'],
        effect: () => {
          host.timezone = request.timezone;
          host.ntp = true;
        },
      };
    case 'nodeSource':
      return withFiles(machine, server, host, {
        files: [
          file(
            PROVISION_PATHS.nodeSource,
            `Types: deb\nURIs: https://deb.nodesource.com/node_${request.major}.x\nSuites: nodistro\nComponents: main\nSigned-By:\n -----BEGIN PGP PUBLIC KEY BLOCK-----\n .\n (NodeSource's signing key, bundled and pinned)\n -----END PGP PUBLIC KEY BLOCK-----\n`,
          ),
        ],
        effect: () => undefined,
      });
    case 'node':
      return {
        ...packageStep(machine, host, ['nodejs'], null),
        serverReaches: request.source === 'nodesource' ? ['deb.nodesource.com'] : ARCHIVE,
        effect: () => {
          host.packages.add('nodejs');
          host.nodeMajor = request.major ?? (host.os.version === '24.04' ? 18 : 22);
        },
      };
    case 'unattendedUpgrades':
      return withFiles(machine, server, host, {
        packages: ['unattended-upgrades'],
        files: [upgradesFile(request.origins)],
        effect: () => undefined,
      });
    case 'profile':
      return withFiles(machine, server, host, {
        before: [command(machine, 'install', 'install', '-d', '-m', '0755', '--', `/etc/${exe}`)],
        files: [profileFile(request.profile)],
        riskClass: 'write',
        effect: () => {
          host.profile = structuredClone(request.profile);
        },
      });
  }
}
