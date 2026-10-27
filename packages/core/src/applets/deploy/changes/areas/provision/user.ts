import { withBrand } from '@suite/brand';
import { ProvisionDeployUserSchema, SshPublicKeyLineSchema } from '@suite/contracts';

import { refusal } from '#core/applets/deploy/refusals';
import {
  command,
  fillTemplate,
  rootFile,
  template,
  unsafeValue,
} from '#core/applets/deploy/changes/templates';
import { managedBody, PROVISION_PATHS, type ProvisionModule, type ProvisionStep } from './module';
import { readOf, sshdGuard } from './sshd';

// The deploy user (deploy Phase 3 plan §3.4, Q1, Q3; review focus 4 and 7): made with `useradd` when it isn't there,
// without a password (useradd leaves it locked), given /var/www (that folder's own owner, never its contents), and its
// keys in root's /etc/ssh/<exe>-keys/<user>, which sshd reads through a drop-in that sorts before cloud-init's. Root
// writes nothing under a home, so a link the deploy user makes there can't turn a write elsewhere. An existing user is
// adopted (uid 1000 and up); one with sudo is warned about (`deployUserSudo`). The change set reloads sshd behind the
// sshd guard, proved by new sessions as the provisioning login and the deploy user.

const { keysDir, keysDropIn } = PROVISION_PATHS;
/** sshd's own files first, then the user's in root's folder; `sshd -T` prints the setting as written. */
const KEYS_SETTING = `.ssh/authorized_keys .ssh/authorized_keys2 ${keysDir}/%u`;
const KEYS_LINE = `authorizedkeysfile ${KEYS_SETTING}`;

export const keysFile = (user: string): string => `${keysDir}/${user}`;

/** The keys file: exactly the profile's lines, each a public key without options. */
export function keysBody(keys: readonly string[]): string {
  if (keys.length === 0 || !keys.every((key) => SshPublicKeyLineSchema.safeParse(key).success))
    throw unsafeValue('authorizedKeys');
  return `${keys.join('\n')}\n`;
}

export const KEYS_DROP_IN_BODY = fillTemplate(template('sshd-keys.conf'), { dir: keysDir });

/** What limits who sshd lets in, as its settings name them: new sessions, not the plan, prove the deploy user gets in. */
const LIMITS: Record<string, string> = {
  allowusers: 'AllowUsers',
  denyusers: 'DenyUsers',
  allowgroups: 'AllowGroups',
  denygroups: 'DenyGroups',
};

export const user: ProvisionModule = {
  paths: (profile) => [keysFile(profile.deployUser), keysDropIn],
  check({ profile, facts, live, server }) {
    const name = profile.deployUser;
    const existing = facts.users.get(name);
    const limits = Object.keys(LIMITS).filter((keyword) =>
      [...facts.sshd.values()].some((settings) => settings.has(keyword)),
    );
    const found = [
      existing === undefined
        ? `No user ${name}`
        : `${name} exists${existing.admin || existing.nopasswd ? ' and has sudo' : ''}`,
      ...(limits.length === 0
        ? []
        : [
            `sshd lets only some users in (${limits.map((keyword) => LIMITS[keyword]).join(', ')}), so new sessions prove ${name} gets in`,
          ]),
    ].join('; ');
    const keysPath = (facts.sshd.get(server.user)?.get('authorizedkeysfile') ?? '').split(' ');
    return {
      found,
      done:
        existing !== undefined &&
        existing.uid >= 1000 &&
        facts.wwwOwner === name &&
        !facts.wwwLink &&
        managedBody(live, keysFile(name)) === keysBody(profile.authorizedKeys) &&
        managedBody(live, keysDropIn) === KEYS_DROP_IN_BODY &&
        keysPath.includes(`${keysDir}/%u`),
      requests: [{ area: 'provision', step: 'user', user: name, keys: profile.authorizedKeys }],
    };
  },
};

export const userStep: ProvisionStep<'user'> = {
  paths: (request) => [keysFile(request.user), keysDropIn],
  plan({ request, server, live, inspected }) {
    const read = readOf(inspected, 'user');
    const name = request.user;
    if (!ProvisionDeployUserSchema.safeParse(name).success) throw unsafeValue('deployUser');
    const existing = read.users.get(name);
    if (existing !== undefined && existing.uid < 1000)
      throw refusal(
        'INVALID_INPUT',
        'deployUserSystem',
        `${name} is a system account on ${server.name}`,
        'Choose another name for the deploy user.',
      );
    if (read.wwwLink)
      throw refusal(
        'INVALID_INPUT',
        'notManaged',
        withBrand(`/var/www on ${server.name} is a link: {brand} doesn’t give it to the deploy user`),
        'Make /var/www a folder, then plan again.',
      );
    const files = [
      rootFile(keysFile(name), keysBody(request.keys)),
      rootFile(keysDropIn, KEYS_DROP_IN_BODY),
    ].filter((file) => managedBody(live, file.path) !== file.body);
    return {
      riskClass: 'provision',
      operations: [
        ...(existing === undefined
          ? [command('other', 'useradd', '--create-home', '--user-group', '--shell', '/bin/bash', '--', name)]
          : []),
        ...(read.wwwOwner === name
          ? []
          : [command('other', 'install', '-d', '-o', name, '-g', name, '-m', '0755', '--', '/var/www')]),
        command('other', 'install', '-d', '-m', '0755', '--', keysDir),
        ...files,
        // sshd reads nothing new without a file: no reload, so no guard.
        ...(files.length === 0
          ? []
          : [command('validate', 'sshd', '-t'), command('reload', 'systemctl', 'reload', 'ssh')]),
      ],
      ...(files.length === 0 ? {} : { guard: sshdGuard(server, name, read.connection, [KEYS_LINE]) }),
    };
  },
};
