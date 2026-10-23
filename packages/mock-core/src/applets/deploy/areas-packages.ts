import type { ServerChangeRequest, ServerServiceId } from '@suite/contracts';

import { command, type Planned } from './change-ops';
import { SERVICE_VERSIONS, type FakeMachine } from './machine';
import { refusal } from './refusals';

// PHP versions and services in the mock (deploy Phase 2 plan §3.4): packages from the ondrej/php PPA and Ubuntu's
// archive, systemd units, and the refusal to remove a PHP version a site still uses.

const SERVICE_PACKAGES: Readonly<Record<ServerServiceId, { pkg: string; unit: string }>> = {
  mysql: { pkg: 'mysql-server', unit: 'mysql' },
  mariadb: { pkg: 'mariadb-server', unit: 'mariadb' },
  postgresql: { pkg: 'postgresql', unit: 'postgresql' },
  redis: { pkg: 'redis-server', unit: 'redis-server' },
};

const PHP_EXTENSIONS = [
  'cli',
  'mbstring',
  'xml',
  'curl',
  'zip',
  'mysql',
  'pgsql',
  'sqlite3',
  'bcmath',
  'intl',
  'gd',
  'redis',
];

export function planPhp(machine: FakeMachine, request: ServerChangeRequest & { area: 'php' }): Planned {
  const { version, action } = request;
  if (action === 'remove' && [...machine.sites.values()].some((site) => site.php === version))
    throw refusal('INVALID_INPUT', 'phpInUse', `A site still uses PHP ${version}`);
  if (action === 'cliDefault')
    return {
      operations: [
        command(machine, 'other', 'update-alternatives', '--set', 'php', `/usr/bin/php${version}`),
      ],
      riskClass: 'write',
      warnings: [],
      serverReaches: [],
      effect: () => {
        for (const php of machine.php) php.cliDefault = php.version === version;
      },
    };
  const packages = [`php${version}-fpm`, ...PHP_EXTENSIONS.map((ext) => `php${version}-${ext}`)];
  const install = action === 'install';
  return {
    operations: [
      {
        kind: 'packages',
        install: install ? packages : [],
        remove: install ? [] : packages,
        sources: install ? ['ppa:ondrej/php'] : [],
      },
      ...(install ? [command(machine, 'enable', 'systemctl', 'enable', '--now', `php${version}-fpm`)] : []),
    ],
    riskClass: install ? 'provision' : 'destructive',
    warnings: install ? ['packagesStay'] : [],
    serverReaches: install ? ['ppa.launchpadcontent.net', 'archive.ubuntu.com'] : [],
    effect: () => {
      machine.php = machine.php.filter((php) => php.version !== version);
      if (install) machine.php.push({ version, fpm: 'active', cliDefault: false });
    },
  };
}

export function planService(
  machine: FakeMachine,
  request: ServerChangeRequest & { area: 'service' },
): Planned {
  const { service, action } = request;
  const { pkg, unit } = SERVICE_PACKAGES[service];
  const set = (patch: Partial<FakeMachine['services'][number]> | null) => () => {
    const rest = machine.services.filter((s) => s.id !== service);
    const current = machine.services.find((s) => s.id === service);
    machine.services =
      patch === null
        ? rest
        : [
            ...rest,
            {
              id: service,
              installed: true,
              active: true,
              version: SERVICE_VERSIONS[service],
              ...current,
              ...patch,
            },
          ];
  };
  if (action === 'install')
    return {
      operations: [
        { kind: 'packages', install: [pkg], remove: [], sources: [] },
        command(machine, 'enable', 'systemctl', 'enable', '--now', unit),
      ],
      riskClass: 'provision',
      warnings: ['packagesStay'],
      serverReaches: ['archive.ubuntu.com'],
      effect: set({ installed: true, active: true }),
    };
  if (action === 'remove')
    return {
      operations: [{ kind: 'packages', install: [], remove: [pkg], sources: [] }],
      riskClass: 'destructive',
      warnings: ['dataStays'],
      serverReaches: [],
      effect: set(null),
    };
  return {
    operations: [command(machine, action, 'systemctl', action, unit)],
    riskClass: 'execute',
    warnings: [],
    serverReaches: [],
    effect: set({ active: action !== 'stop' }),
  };
}
