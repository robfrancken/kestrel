import { z } from 'zod';

import { hasControl, utf8Text } from '#contracts/text';

// Deploy Phase 3 plan §3.1, §3.4 and §5.1 (2.31.0): what a provisioning run applies, and its steps as change
// requests. The profile holds no secret: a deploy user's name and the public halves of the keys that may log in as
// it. Every value is checked here as the server-side file or command it reaches will need it, and the core checks it
// again where it renders. Provisioning only adds: a smaller profile removes nothing.

export const PROVISION_DATABASES = ['none', 'mysql', 'mariadb', 'postgresql'] as const;
export type ProvisionDatabase = (typeof PROVISION_DATABASES)[number];

/** `keys`: root logs in by key only (`PermitRootLogin prohibit-password`); `no`: root can't log in over SSH. */
export const PROVISION_ROOT_LOGINS = ['keys', 'no'] as const;
export type ProvisionRootLogin = (typeof PROVISION_ROOT_LOGINS)[number];

export const PROVISION_NODE_SOURCES = ['nodesource', 'archive'] as const;
export type ProvisionNodeSource = (typeof PROVISION_NODE_SOURCES)[number];

/** NodeSource with an LTS major (even), Ubuntu's archive, or no Node. */
export type ProvisionNode = { source: 'nodesource'; major: number } | { source: 'archive' } | null;

/** The apt origins besides Ubuntu's own that unattended upgrades may update: the PHP PPA and NodeSource. */
export const PROVISION_UPGRADE_ORIGINS = ['ondrejPhp', 'nodesource'] as const;
export type ProvisionUpgradeOrigin = (typeof PROVISION_UPGRADE_ORIGINS)[number];

/** The key types an `authorized_keys` line may have; `ssh-rsa` only from SSH_RSA_MIN_BITS. */
export const SSH_PUBLIC_KEY_TYPES = [
  'ssh-ed25519',
  'ecdsa-sha2-nistp256',
  'ecdsa-sha2-nistp384',
  'ecdsa-sha2-nistp521',
  'sk-ssh-ed25519@openssh.com',
  'sk-ecdsa-sha2-nistp256@openssh.com',
  'ssh-rsa',
] as const;
export type SshPublicKeyType = (typeof SSH_PUBLIC_KEY_TYPES)[number];

export const SSH_RSA_MIN_BITS = 2048;
export const PROVISION_KEYS_MAX = 20;
/** One public key line: the longest RSA key OpenSSH makes (16,384 bits) is under 3 KiB, with room for a comment. */
export const PROVISION_KEY_MAX_BYTES = 8 * 1024;
/**
 * Every key line together, a newline each (review of #315): the keys file and the profile file stay well inside
 * SERVER_FILE_MAX_BYTES, so a valid profile never renders a change set the contract refuses.
 */
export const PROVISION_KEYS_MAX_BYTES = 64 * 1024;
export const PROVISION_PHP_MAX = 4;
export const PROVISION_SWAP_MIB_MIN = 256;
export const PROVISION_SWAP_MIB_MAX = 65_536;
export const PROVISION_TIMEZONE_MAX_LENGTH = 64;

/**
 * Names a deploy user can't take: root, nginx's user, nobody, and the accounts Ubuntu or the services provisioning
 * installs create. The core also refuses an existing user below uid 1000 (`deployUserSystem`).
 */
export const PROVISION_RESERVED_USERS = [
  'root',
  'daemon',
  'bin',
  'sys',
  'sync',
  'games',
  'man',
  'lp',
  'mail',
  'news',
  'uucp',
  'proxy',
  'www-data',
  'backup',
  'list',
  'irc',
  'gnats',
  'nobody',
  '_apt',
  'messagebus',
  'syslog',
  'sshd',
  'uuidd',
  'tcpdump',
  'tss',
  'landscape',
  'pollinate',
  'polkitd',
  'dnsmasq',
  'lxd',
  'mysql',
  'postgres',
  'redis',
  'nginx',
  // Names that read as an administrator's (review of #315): the deploy user never has sudo.
  'admin',
  'sudo',
  'wheel',
  'adm',
] as const;

export interface ProvisionProfile {
  version: 1;
  /** PHP versions to have side by side ('8.3'); `cliDefault` is one of them. */
  php: string[];
  cliDefault: string;
  database: ProvisionDatabase;
  redis: boolean;
  node: ProvisionNode;
  deployUser: string;
  /**
   * The public keys that may log in as the deploy user, one `authorized_keys` line each without options. Empty in a
   * suggestion with nothing to offer; deploy.provision.plan refuses `noAuthorizedKeys` then.
   */
  authorizedKeys: string[];
  rootLogin: ProvisionRootLogin;
  /** 0: no swap file. Otherwise added only when the Server has no swap at all. */
  swapMiB: number;
  timezone: string;
  unattendedUpgrades: boolean;
  fail2ban: boolean;
  /**
   * Monitor applet design §4.8 and MON-29 (2.60.0): a key-only `<exe>-monitor` login for the monitor applet, which the
   * `authorizedKeys` may log in as, in `adm` and `systemd-journal`, with one sudoers line for its read helper. Absent
   * or false: off, and turning it off removes nothing (the `monitorAccess` area's `remove` does, as its own change set).
   */
  monitorAccess?: boolean;
}

// ── Public keys ───────────────────────────────────────────────────────────────────────────────────────────────────

/** Why a key line isn't offered or accepted: options before the key, a weak key, another type, or anything else. */
export type SshPublicKeyIssue = 'options' | 'weak' | 'type' | 'format';

/** A parsed `authorized_keys` line: its type, its wire-format key, and its comment ('' without one). */
export interface SshPublicKey {
  type: SshPublicKeyType;
  blob: Uint8Array;
  comment: string;
}

const KEY_LINE = /^(\S+) ([A-Za-z0-9+/]+={0,2})(?: (.*))?$/;
const TYPES: ReadonlySet<string> = new Set(SSH_PUBLIC_KEY_TYPES);

function decodeBase64(text: string): Uint8Array | null {
  if (text.length % 4 !== 0) return null;
  try {
    return Uint8Array.from(atob(text), (char) => char.charCodeAt(0));
  } catch {
    return null;
  }
}

/** The wire format's length-prefixed strings, in order; null when one runs past the end. */
function sshStrings(blob: Uint8Array): Uint8Array[] | null {
  const parts: Uint8Array[] = [];
  for (let at = 0; at < blob.length;) {
    if (at + 4 > blob.length) return null;
    const length = ((blob[at]! << 24) | (blob[at + 1]! << 16) | (blob[at + 2]! << 8) | blob[at + 3]!) >>> 0;
    at += 4;
    if (at + length > blob.length) return null;
    parts.push(blob.subarray(at, at + length));
    at += length;
  }
  return parts;
}

const ascii = (bytes: Uint8Array | undefined): string =>
  bytes === undefined ? '' : String.fromCharCode(...bytes.subarray(0, 64));

/** An mpint's size in bits, its leading zero bytes left out. */
function bits(mpint: Uint8Array): number {
  let first = 0;
  while (first < mpint.length && mpint[first] === 0) first += 1;
  if (first === mpint.length) return 0;
  return (mpint.length - first - 1) * 8 + (32 - Math.clz32(mpint[first]!));
}

/** The key's own problem, once its line has the shape `<type> <base64>[ <comment>]`. */
function keyIssue(type: string, blob: Uint8Array): SshPublicKeyIssue | null {
  if (!TYPES.has(type)) return 'type';
  const parts = sshStrings(blob);
  if (parts === null || ascii(parts[0]) !== type) return 'format';
  switch (type) {
    case 'ssh-ed25519':
      return parts.length === 2 && parts[1]!.length === 32 ? null : 'format';
    case 'sk-ssh-ed25519@openssh.com':
      return parts.length === 3 && parts[1]!.length === 32 ? null : 'format';
    case 'ssh-rsa':
      if (parts.length !== 3) return 'format';
      return bits(parts[2]!) >= SSH_RSA_MIN_BITS ? null : 'weak';
    default: {
      // ecdsa-sha2-<curve>[@openssh.com]: the curve's name, then the point (and the application, for a security key).
      const curve = type.replace(/^(?:sk-)?ecdsa-sha2-/, '').replace(/@openssh\.com$/, '');
      const expected = type.startsWith('sk-') ? 4 : 3;
      return parts.length === expected && ascii(parts[1]) === curve ? null : 'format';
    }
  }
}

/**
 * A key line's parts, past any options (`from=…`, `command=…`, `restrict`) before a known key type: the type, the
 * wire-format key and the comment, and whether options came first. Null without a decodable key. The type isn't
 * checked here: sshPublicKeyIssue says whether provisioning may use it, and the core fingerprints `blob` either way.
 */
export function sshPublicKeyParts(
  line: string,
): { type: string; blob: Uint8Array; comment: string; options: boolean } | null {
  const plain = KEY_LINE.exec(line);
  const words = line.split(' ');
  const at = plain === null ? words.findIndex((word, index) => index > 0 && TYPES.has(word)) : 0;
  const match = plain ?? (at > 0 ? KEY_LINE.exec(words.slice(at).join(' ')) : null);
  const blob = match === null ? null : decodeBase64(match[2]!);
  if (match === null || blob === null) return null;
  return { type: match[1]!, blob, comment: match[3] ?? '', options: plain === null };
}

/** What is wrong with one `authorized_keys` line, or null when provisioning may use it as it is. */
export function sshPublicKeyIssue(line: string): SshPublicKeyIssue | null {
  if (new TextEncoder().encode(line).length > PROVISION_KEY_MAX_BYTES || hasControl(line)) return 'format';
  const parts = sshPublicKeyParts(line);
  if (parts === null) return 'format';
  return parts.options ? 'options' : keyIssue(parts.type, parts.blob);
}

/** One `authorized_keys` line provisioning may use, parsed; null for any SshPublicKeyIssue. */
export function parseSshPublicKey(line: string): SshPublicKey | null {
  if (sshPublicKeyIssue(line) !== null) return null;
  const { type, blob, comment } = sshPublicKeyParts(line)!;
  return { type: type as SshPublicKeyType, blob, comment };
}

// ── Schemas ──────────────────────────────────────────────────────────────────────────────────────────────────────

const PHP_VERSION = /^\d{1,2}\.\d{1,2}$/;
const UNIX_NAME = /^[a-z_][a-z0-9_-]{0,31}$/;
const TIMEZONE = /^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+){0,2}$/;
const RESERVED: ReadonlySet<string> = new Set(PROVISION_RESERVED_USERS);
const unique = (values: readonly string[]) => new Set(values).size === values.length;

export const ProvisionDatabaseSchema = z.enum(PROVISION_DATABASES);
export const ProvisionRootLoginSchema = z.enum(PROVISION_ROOT_LOGINS);
export const ProvisionNodeSourceSchema = z.enum(PROVISION_NODE_SOURCES);
export const ProvisionUpgradeOriginSchema = z.enum(PROVISION_UPGRADE_ORIGINS);

export const ProvisionPhpVersionSchema = z.string().regex(PHP_VERSION, "Must be a PHP version such as '8.3'");

/** An LTS major for NodeSource's `node_<major>.x` repository. */
export const ProvisionNodeMajorSchema = z
  .number()
  .int()
  .min(20)
  .max(40)
  .refine((major) => major % 2 === 0, 'Node’s LTS releases have even majors');

export const ProvisionNodeSchema = z
  .discriminatedUnion('source', [
    z.strictObject({ source: z.literal('nodesource'), major: ProvisionNodeMajorSchema }),
    z.strictObject({ source: z.literal('archive') }),
  ])
  .nullable();

export const ProvisionDeployUserSchema = z
  .string()
  .regex(UNIX_NAME, 'Lowercase letters, digits, _ and -, starting with a letter or _')
  .refine((name) => !RESERVED.has(name), 'That name belongs to the system or a service');

/** One `authorized_keys` line without options, of an allowed type (sshPublicKeyIssue). */
export const SshPublicKeyLineSchema = utf8Text(PROVISION_KEY_MAX_BYTES, 'A public key').refine(
  (line) => sshPublicKeyIssue(line) === null,
  'Must be one public key line, without options, of an allowed type',
);

/** What makes two key lines one key: its type and key, whatever its comment (review of #315). */
const keyOf = (line: string): string => line.split(' ').slice(0, 2).join(' ');
const bytesOf = (text: string): number => new TextEncoder().encode(text).length;

const keyList = (min: number) =>
  z
    .array(SshPublicKeyLineSchema)
    .min(min)
    .max(PROVISION_KEYS_MAX)
    .refine((keys) => unique(keys.map(keyOf)), 'Each key once')
    .refine(
      (keys) => keys.reduce((total, key) => total + bytesOf(key) + 1, 0) <= PROVISION_KEYS_MAX_BYTES,
      `The keys may be at most ${PROVISION_KEYS_MAX_BYTES} bytes together`,
    );

/** The keys a login takes (2.60.0): 1 to PROVISION_KEYS_MAX lines, each key once, as the deploy user's are. */
export const ProvisionLoginKeysSchema = keyList(1);

export const ProvisionTimezoneSchema = z
  .string()
  .max(PROVISION_TIMEZONE_MAX_LENGTH)
  .regex(TIMEZONE, "Must be a time zone such as 'UTC' or 'Europe/Berlin'");

export const ProvisionSwapMiBSchema = z
  .number()
  .int()
  .min(PROVISION_SWAP_MIB_MIN)
  .max(PROVISION_SWAP_MIB_MAX);

export const ProvisionProfileSchema = z
  .strictObject({
    version: z.literal(1),
    php: z.array(ProvisionPhpVersionSchema).min(1).max(PROVISION_PHP_MAX).refine(unique, 'Each version once'),
    cliDefault: ProvisionPhpVersionSchema,
    database: ProvisionDatabaseSchema,
    redis: z.boolean(),
    node: ProvisionNodeSchema,
    deployUser: ProvisionDeployUserSchema,
    authorizedKeys: keyList(0),
    rootLogin: ProvisionRootLoginSchema,
    swapMiB: z.union([z.literal(0), ProvisionSwapMiBSchema]),
    timezone: ProvisionTimezoneSchema,
    unattendedUpgrades: z.boolean(),
    fail2ban: z.boolean(),
    monitorAccess: z.boolean().optional(),
  })
  .refine((profile) => profile.php.includes(profile.cliDefault), {
    message: 'The CLI default is one of the PHP versions',
    path: ['cliDefault'],
  });

// ── Steps (the `provision` area's change requests, §3.4) ─────────────────────────────────────────────────────────

/**
 * The steps of the `provision` area, each one change set. PHP, the database, Redis and the firewall plan their own
 * Phase 2 areas' requests instead.
 */
export const PROVISION_STEPS = [
  'base',
  'user',
  'ssh',
  'swap',
  'time',
  'nginx',
  'composer',
  'nodeSource',
  'node',
  'supervisor',
  'certbot',
  'unattendedUpgrades',
  'fail2ban',
  'profile',
] as const;
export type ProvisionStepId = (typeof PROVISION_STEPS)[number];

/** The steps whose change sets need nothing but the step's name. */
export const PROVISION_PLAIN_STEPS = [
  'base',
  'nginx',
  'composer',
  'supervisor',
  'certbot',
  'fail2ban',
] as const;

/** One provisioning step, with only its own values: the user, its keys, the swap size, the zone… */
export type ProvisionStepRequest =
  | { area: 'provision'; step: (typeof PROVISION_PLAIN_STEPS)[number] }
  | { area: 'provision'; step: 'user'; user: string; keys: string[] }
  | { area: 'provision'; step: 'ssh'; user: string; rootLogin: ProvisionRootLogin }
  | { area: 'provision'; step: 'swap'; mib: number }
  | { area: 'provision'; step: 'time'; timezone: string }
  | { area: 'provision'; step: 'nodeSource'; major: number }
  | { area: 'provision'; step: 'node'; source: 'nodesource'; major: number }
  | { area: 'provision'; step: 'node'; source: 'archive'; major: null }
  | { area: 'provision'; step: 'unattendedUpgrades'; origins: ProvisionUpgradeOrigin[] }
  | { area: 'provision'; step: 'profile'; profile: ProvisionProfile };

const area = { area: z.literal('provision') };

export const ProvisionStepRequestSchema = z.discriminatedUnion('step', [
  z.strictObject({ ...area, step: z.enum(PROVISION_PLAIN_STEPS) }),
  z.strictObject({
    ...area,
    step: z.literal('user'),
    user: ProvisionDeployUserSchema,
    keys: ProvisionLoginKeysSchema,
  }),
  z.strictObject({
    ...area,
    step: z.literal('ssh'),
    user: ProvisionDeployUserSchema,
    rootLogin: ProvisionRootLoginSchema,
  }),
  z.strictObject({ ...area, step: z.literal('swap'), mib: ProvisionSwapMiBSchema }),
  z.strictObject({ ...area, step: z.literal('time'), timezone: ProvisionTimezoneSchema }),
  z.strictObject({ ...area, step: z.literal('nodeSource'), major: ProvisionNodeMajorSchema }),
  z.discriminatedUnion('source', [
    z.strictObject({
      ...area,
      step: z.literal('node'),
      source: z.literal('nodesource'),
      major: ProvisionNodeMajorSchema,
    }),
    z.strictObject({ ...area, step: z.literal('node'), source: z.literal('archive'), major: z.null() }),
  ]),
  z.strictObject({
    ...area,
    step: z.literal('unattendedUpgrades'),
    origins: z
      .array(ProvisionUpgradeOriginSchema)
      .max(PROVISION_UPGRADE_ORIGINS.length)
      .refine(unique, 'Each origin once'),
  }),
  z.strictObject({ ...area, step: z.literal('profile'), profile: ProvisionProfileSchema }),
]);
