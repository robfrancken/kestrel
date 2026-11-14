import type {
  FirewallRule,
  ProvisionModuleId,
  ProvisionModulePlan,
  ProvisionProfile,
  Server,
  ServerChangeRequest,
} from '@suite/contracts';

import type { MockState } from '#mock-core/runtime/state';
import {
  BASE_PACKAGES,
  hardeningFile,
  PROVISION_PATHS,
  profileFile,
  upgradesFile,
  userFiles,
} from './areas-provision';
import { MONITOR_USER, monitorAccessFiles } from './areas-monitor-access';
import { machineOf } from './machine';
import type { FakeHost } from './store';

// Each provisioning module's check on the fake Server (deploy Phase 3 plan §3.4): `off` when the profile turns it
// off, `done` when what it installs is there, else the requests whose change sets add what is missing. Package lists
// are always whole (§2 choice 4), so a plan doesn't depend on which module installed a shared package.

export const sameZone = (a: string, b: string): boolean => a === b || (a === 'UTC' && b === 'Etc/UTC');
export const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** The firewall rules provisioning needs: SSH on the port this session uses, HTTP and HTTPS. */
const requiredRules = (sshPort: number): FirewallRule[] =>
  [
    [sshPort, 'ssh'],
    [80, 'http'],
    [443, 'https'],
  ].map(([port, comment]) => ({
    action: 'allow',
    port: port as number,
    toPort: null,
    proto: 'tcp',
    from: 'any',
    comment: comment as string,
  }));

interface ModuleDraft {
  id: ProvisionModuleId;
  state: ProvisionModulePlan['state'];
  found: string;
  requests: ServerChangeRequest[];
}

/** Each module's check on the fake Server, and the requests it plans when something is missing (§3.4). */
export function modulesFor(
  mock: MockState,
  server: Server,
  host: FakeHost,
  profile: ProvisionProfile,
): ModuleDraft[] {
  const machine = machineOf(mock, server.id);
  const step = (values: object) => ({ area: 'provision', ...values }) as ServerChangeRequest;
  const draft = (
    id: ProvisionModuleId,
    done: boolean,
    found: string,
    requests: ServerChangeRequest[],
  ): ModuleDraft => ({
    id,
    state: done ? 'done' : 'apply',
    found,
    requests: done ? [] : requests,
  });
  const off = (id: ProvisionModuleId): ModuleDraft => ({ id, state: 'off', found: '', requests: [] });
  const body = (path: string): string | undefined => machine.files.get(path)?.body;
  const installed = (name: string): boolean => host.packages.has(name);

  const { deployUser: user, authorizedKeys: keys } = profile;
  const known = host.users.get(user);
  const [keysFile, keysDropIn] = userFiles(user, keys);
  const missingBase = BASE_PACKAGES.filter((name) => !installed(name));
  const rootLogin = profile.rootLogin === 'keys' ? 'prohibit-password' : 'no';
  const rules = requiredRules(machine.client.port);
  const missingRules = rules.filter(
    (rule) =>
      !machine.firewall.rules.some(
        (live) =>
          live.action !== 'deny' && live.port === rule.port && live.proto !== 'udp' && live.from === 'any',
      ),
  );
  const missingPhp = profile.php.filter((version) => !machine.php.some((p) => p.version === version));
  const cliDefault = machine.php.find((p) => p.cliDefault)?.version ?? null;
  const origins = ['ondrejPhp', ...(profile.node?.source === 'nodesource' ? ['nodesource'] : [])];
  const service = (id: 'mysql' | 'mariadb' | 'postgresql' | 'redis') =>
    machine.services.find((s) => s.id === id)?.installed === true;
  const pkg = (id: ProvisionModuleId, name: string, wanted = true): ModuleDraft =>
    wanted
      ? draft(id, installed(name), installed(name) ? `${name} installed` : `${name} isn’t installed`, [
          step({ step: id }),
        ])
      : off(id);

  return [
    draft(
      'base',
      missingBase.length === 0,
      `${BASE_PACKAGES.length - missingBase.length} of ${plural(BASE_PACKAGES.length, 'package')} installed`,
      [step({ step: 'base' })],
    ),
    draft(
      'user',
      known !== undefined &&
        host.wwwOwner === user &&
        body(keysFile!.path) === keysFile!.body &&
        body(keysDropIn!.path) === keysDropIn!.body,
      known === undefined ? `No user ${user}` : `${user} exists${known.sudo ? ' and has sudo' : ''}`,
      [step({ step: 'user', user, keys })],
    ),
    draft(
      'ssh',
      !host.sshd.passwordLogin &&
        host.sshd.rootLogin === rootLogin &&
        body(PROVISION_PATHS.hardening) === hardeningFile(profile.rootLogin).body,
      `Password login ${host.sshd.passwordLogin ? 'on' : 'off'}, root login ${host.sshd.rootLogin}`,
      [step({ step: 'ssh', user, rootLogin: profile.rootLogin })],
    ),
    profile.swapMiB === 0
      ? off('swap')
      : draft(
          'swap',
          host.swapKb > 0,
          host.swapKb > 0 ? `${(host.swapKb / 1024 / 1024).toFixed(1)} GiB of swap is active` : 'No swap',
          [step({ step: 'swap', mib: profile.swapMiB })],
        ),
    draft(
      'time',
      sameZone(profile.timezone, host.timezone) && host.ntp,
      `Time zone ${host.timezone}, NTP ${host.ntp ? 'on' : 'off'}`,
      [step({ step: 'time', timezone: profile.timezone })],
    ),
    draft(
      'firewall',
      machine.firewall.active && missingRules.length === 0,
      `ufw ${machine.firewall.active ? 'active' : 'inactive'}, ${plural(machine.firewall.rules.length, 'rule')}`,
      [
        {
          area: 'firewall',
          action: 'apply',
          rules: [...machine.firewall.rules, ...missingRules],
          enable: true,
        },
      ],
    ),
    pkg('nginx', 'nginx'),
    draft(
      'php',
      missingPhp.length === 0 && cliDefault === profile.cliDefault,
      machine.php.length === 0 ? 'No PHP' : `PHP ${machine.php.map((p) => p.version).join(', ')}`,
      [
        ...missingPhp.map((version): ServerChangeRequest => ({ area: 'php', version, action: 'install' })),
        ...(cliDefault === profile.cliDefault
          ? []
          : [{ area: 'php', version: profile.cliDefault, action: 'cliDefault' } as const]),
      ],
    ),
    draft('composer', host.composer, host.composer ? 'Composer installed' : 'No Composer', [
      step({ step: 'composer' }),
    ]),
    profile.node === null
      ? off('node')
      : draft(
          'node',
          profile.node.source === 'nodesource'
            ? host.nodeMajor === profile.node.major
            : host.nodeMajor !== null,
          host.nodeMajor === null ? 'No Node' : `Node ${host.nodeMajor}`,
          profile.node.source === 'nodesource'
            ? [
                step({ step: 'nodeSource', major: profile.node.major }),
                step({ step: 'node', source: 'nodesource', major: profile.node.major }),
              ]
            : [step({ step: 'node', source: 'archive', major: null })],
        ),
    profile.database === 'none'
      ? off('database')
      : draft(
          'database',
          service(profile.database),
          service(profile.database) ? `${profile.database} installed` : `No ${profile.database}`,
          [{ area: 'service', service: profile.database, action: 'install' }],
        ),
    profile.redis
      ? draft('redis', service('redis'), service('redis') ? 'Redis installed' : 'No Redis', [
          { area: 'service', service: 'redis', action: 'install' },
        ])
      : off('redis'),
    pkg('supervisor', 'supervisor'),
    pkg('certbot', 'certbot'),
    profile.unattendedUpgrades
      ? draft(
          'unattendedUpgrades',
          installed('unattended-upgrades') &&
            body(PROVISION_PATHS.autoUpgrades) === upgradesFile(origins).body,
          installed('unattended-upgrades')
            ? 'unattended-upgrades installed'
            : 'unattended-upgrades isn’t installed',
          [step({ step: 'unattendedUpgrades', origins })],
        )
      : off('unattendedUpgrades'),
    pkg('fail2ban', 'fail2ban', profile.fail2ban),
    // 2.60.0: on when the profile turns it on; the login takes the profile's keys, and keeps the logs it may read.
    profile.monitorAccess === true
      ? draft(
          'monitorAccess',
          host.monitorAccess !== null &&
            monitorAccessFiles(keys, host.monitorAccess.sources).every((one) => body(one.path) === one.body),
          host.monitorAccess === null ? `No ${MONITOR_USER} login` : `${MONITOR_USER} reads the logs`,
          [{ area: 'monitorAccess', action: 'install', keys, sources: host.monitorAccess?.sources ?? [] }],
        )
      : off('monitorAccess'),
    draft(
      'profile',
      body(PROVISION_PATHS.profile) === profileFile(profile).body,
      host.profile === null ? 'No profile recorded' : 'A profile is recorded',
      [step({ step: 'profile', profile })],
    ),
  ];
}
