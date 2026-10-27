import { withBrand } from '@suite/brand';
import { ProvisionDeployUserSchema, SshPublicKeyLineSchema, type Server } from '@suite/contracts';

import { refusal } from '#core/applets/deploy/refusals';
import {
  command,
  fillTemplate,
  rootFile,
  template,
  unsafeValue,
} from '#core/applets/deploy/changes/templates';
import {
  managedBody,
  PROVISION_PATHS,
  type ProvisionModule,
  type ProvisionRead,
  type ProvisionStep,
} from './module';
import { readOf, sshdGuard } from './sshd';

// The deploy user (deploy Phase 3 plan §3.4, Q1, Q3; review focus 4 and 7): made with `useradd` when it isn't there,
// without a password (useradd leaves it locked), given /var/www (that folder's own owner, never its contents), and its
// keys in root's /etc/ssh/<exe>-keys/<user>, which sshd reads through a drop-in that sorts before cloud-init's. Root
// writes nothing under a home, so a link the deploy user makes there can't turn a write elsewhere. An existing user is
// adopted when it is an ordinary login (uid 1000–59999, a login shell); one with sudo is warned about
// (`deployUserSudo`). sshd keeps the first AuthorizedKeysFile it reads, so the drop-in names the key files sshd reads
// now, then root's (review of #338). The change set reloads sshd behind the sshd guard, proved by new sessions as the
// provisioning login and the deploy user.

const { keysDir, keysDropIn } = PROVISION_PATHS;
/** sshd's default AuthorizedKeysFile. */
const DEFAULT_KEY_FILES = '.ssh/authorized_keys .ssh/authorized_keys2';
/** Root's file of each user's keys, as AuthorizedKeysFile names it. */
const OURS = `${keysDir}/%u`;
/** A key file sshd's setting can name and a drop-in can repeat as it is: a plain path, with sshd's % tokens. */
const KEY_FILE = /^[A-Za-z0-9._/%~+-]{1,256}$/;
/** Ordinary logins: below are system accounts, above them `nobody` and the ids snaps and containers use. */
const LOGIN_UIDS = { from: 1000, to: 59_999 } as const;

export const keysFile = (user: string): string => `${keysDir}/${user}`;

/** The keys file: exactly the profile's lines, each a public key without options. */
export function keysBody(keys: readonly string[]): string {
  if (keys.length === 0 || !keys.every((key) => SshPublicKeyLineSchema.safeParse(key).success))
    throw unsafeValue('authorizedKeys');
  return `${keys.join('\n')}\n`;
}

/** The drop-in: the key files sshd reads besides root's (`theirs`), then root's. */
export const keysDropInBody = (theirs: string): string =>
  fillTemplate(template('sshd-keys.conf'), { files: [theirs, OURS].filter(Boolean).join(' ') });

export const KEYS_DROP_IN_BODY = keysDropInBody(DEFAULT_KEY_FILES);

const overridden = (message: string, hint: string) =>
  refusal('INVALID_INPUT', 'sshdOverridden', withBrand(message), hint);

/**
 * The key files sshd reads now for `logins`, without root's (review of #338): sshd's default when it didn't say, the
 * same for every login (a Match block that gives some another can't share one drop-in), each a plain path.
 */
function keyFilesOf(read: ProvisionRead, logins: readonly string[], server: Server): string {
  const values = [
    ...new Set(logins.flatMap((login) => read.sshd.get(login)?.get('authorizedkeysfile') ?? [])),
  ];
  if (values.length > 1)
    throw overridden(
      `sshd on ${server.name} reads keys from different files for ${logins.join(' and ')} (a Match block): {brand} can’t add the deploy user’s to all of them`,
      'Give every login the same AuthorizedKeysFile, then plan again.',
    );
  const theirs = (values[0] ?? DEFAULT_KEY_FILES).split(' ').filter((path) => path !== '' && path !== OURS);
  if (!theirs.every((path) => KEY_FILE.test(path)))
    throw overridden(
      `sshd’s AuthorizedKeysFile on ${server.name} names a path {brand}’s drop-in can’t repeat`,
      'Name plain paths in AuthorizedKeysFile, then plan again.',
    );
  // `none` turns key files off; root's file is then the only one.
  return theirs.filter((path) => path !== 'none').join(' ');
}

/** The first login whose sshd doesn't read root's keys file, with what it reads; null when all of them do. */
function notReading(read: ProvisionRead, logins: readonly string[]): { login: string; value: string } | null {
  for (const login of logins) {
    const value = read.sshd.get(login)?.get('authorizedkeysfile');
    if (!(value ?? '').split(' ').includes(OURS)) return { login, value: value ?? 'nothing sshd said' };
  }
  return null;
}

/**
 * An existing user of `name` that provisioning can't adopt (review of #338): a system account (uid outside 1000–59999)
 * or one without a login shell, which a key login would "prove" without opening a shell.
 */
export function refuseSystemAccount(read: ProvisionRead, name: string, server: Server): void {
  const existing = read.users.get(name);
  if (existing === undefined) return;
  if (
    existing.uid < LOGIN_UIDS.from ||
    existing.uid > LOGIN_UIDS.to ||
    /(?:^|\/)(?:nologin|false)$/.test(existing.shell ?? '')
  )
    throw refusal(
      'INVALID_INPUT',
      'deployUserSystem',
      `${name} is a system account on ${server.name}, or one that can’t log in`,
      'Choose another name for the deploy user.',
    );
}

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
    const logins = [server.user, name];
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
    return {
      found,
      done:
        existing !== undefined &&
        facts.wwwOwner === name &&
        !facts.wwwLink &&
        managedBody(live, keysFile(name)) === keysBody(profile.authorizedKeys) &&
        notReading(facts, logins) === null &&
        managedBody(live, keysDropIn) === keysDropInBody(keyFilesOf(facts, logins, server)),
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
    const logins = [server.user, name];
    refuseSystemAccount(read, name, server);
    const existing = read.users.get(name);
    if (read.wwwLink)
      throw refusal(
        'INVALID_INPUT',
        'notManaged',
        withBrand(`/var/www on ${server.name} is a link: {brand} doesn’t give it to the deploy user`),
        'Make /var/www a folder, then plan again.',
      );
    // useradd --user-group makes the group <name>, and /var/www goes to <name>:<name> (review of #338).
    if (existing === undefined && read.existingGroups.has(name))
      throw refusal(
        'INVALID_INPUT',
        'deployUserReserved',
        `A group named ${name} is on ${server.name} already, without a user of that name`,
        'Choose another name for the deploy user.',
      );
    const giveWww = read.wwwOwner !== name;
    if (existing !== undefined && giveWww && existing.primaryGroup !== name)
      throw refusal(
        'INVALID_INPUT',
        'deployUserReserved',
        `${name}’s primary group on ${server.name} is ${existing.primaryGroup ?? 'another'}: /var/www goes to ${name}:${name}`,
        `Give ${name} a group of its own (usermod -g ${name}), or choose another name.`,
      );
    // {brand}'s drop-in there, yet sshd doesn't read root's keys file: a file sshd reads first, or a Match block, wins
    // over it, so writing it again would change nothing, on every run (review of #338).
    const missing = managedBody(live, keysDropIn) === null ? null : notReading(read, logins);
    if (missing !== null)
      throw overridden(
        `"authorizedkeysfile ${missing.value}" is what sshd gives ${missing.login} on ${server.name}, though {brand}’s drop-in adds ${OURS}: a file sshd reads first, or a Match block, overrides it`,
        'Look at sshd -T -C user=<user> on the Server, and at the files in /etc/ssh/sshd_config.d.',
      );
    const theirs = keyFilesOf(read, logins, server);
    const files = [
      rootFile(keysFile(name), keysBody(request.keys)),
      rootFile(keysDropIn, keysDropInBody(theirs)),
    ].filter((file) => managedBody(live, file.path) !== file.body);
    return {
      riskClass: 'provision',
      operations: [
        ...(existing === undefined
          ? [command('other', 'useradd', '--create-home', '--user-group', '--shell', '/bin/bash', '--', name)]
          : []),
        ...(giveWww
          ? [command('other', 'install', '-d', '-o', name, '-g', name, '-m', '0755', '--', '/var/www')]
          : []),
        // Root's keys folder, and sshd's check and reload, only with a file to write (no guard otherwise).
        ...(files.length === 0
          ? []
          : [
              command('other', 'install', '-d', '-m', '0755', '--', keysDir),
              ...files,
              command('validate', 'sshd', '-t'),
              command('reload', 'systemctl', 'reload', 'ssh'),
            ]),
      ],
      ...(files.length === 0
        ? {}
        : {
            guard: sshdGuard(server, name, read.connection, [
              `authorizedkeysfile ${[theirs, OURS].filter(Boolean).join(' ')}`,
            ]),
          }),
    };
  },
};
