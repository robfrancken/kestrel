import { brand } from '@suite/brand';
import {
  PROVISION_KEYS_MAX,
  ProvisionProfileSchema,
  sshPublicKeyIssue,
  sshPublicKeyParts,
  type ProvisionCheck,
  type ProvisionDatabase,
  type ProvisionNode,
  type ProvisionProfile,
  type ProvisionRootLogin,
  type ServerManagedState,
  type SshPublicKeyIssue,
} from '@suite/contracts';

// The Provision tab's rules (deploy Phase 3 plan §3.1, §3.8), as plain functions of the contract's values: the form
// as it is edited, starting from the profile the Server records or else the suggestion; the login's keys as a
// checklist, one row per key; a pasted key, checked with the contract's own rules before it joins the list; and the
// profile Plan sends, read with the contract's schema, or the first field it gets wrong. Keys are public halves only.

/** The PHP versions the form offers (plan §3.8), newest first; the PPA may still lack one for a release. */
export const PROVISION_PHP_VERSIONS = ['8.5', '8.4', '8.3', '8.2', '8.1'] as const;

/** One key of the checklist. `line` is null for a login key that isn't offered: it is listed, never chosen. */
export interface KeyRow {
  line: string | null;
  type: string;
  fingerprint: string;
  comment: string;
  chosen: boolean;
}

/** Node as one choice: none, Ubuntu's archive, or NodeSource with its major. */
export type NodeChoice = 'none' | 'archive' | `nodesource-${number}`;

/** The profile as the form holds it: numbers as typed, keys as the checklist. */
export interface ProfileDraft {
  php: string[];
  cliDefault: string;
  database: ProvisionDatabase;
  redis: boolean;
  node: NodeChoice;
  deployUser: string;
  keys: KeyRow[];
  rootLogin: ProvisionRootLogin;
  swapMiB: string;
  timezone: string;
  unattendedUpgrades: boolean;
  fail2ban: boolean;
}

/** The fields the form can get wrong, each with its own message. */
export const PROFILE_FIELDS = [
  'php',
  'cliDefault',
  'deployUser',
  'authorizedKeys',
  'swapMiB',
  'timezone',
] as const;
export type ProfileField = (typeof PROFILE_FIELDS)[number];

/** Where the Server records its profile (plan Q12): a managed file, so the managed state lists it once written. */
const PROFILE_PATH = `/etc/${brand.executableName}/provision.conf`;

/** The Server records a profile: provisioning finished its last module there. */
export const hasProfile = (state: ServerManagedState): boolean =>
  state.files.some((file) => file.path === PROFILE_PATH);

/** OpenSSH's SHA256 fingerprint of a key: base64 of its SHA-256, without padding. */
export async function fingerprintOf(blob: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(blob)));
  return `SHA256:${btoa(String.fromCharCode(...digest)).replace(/=+$/, '')}`;
}

/** A row for a key line provisioning may use; null for any SshPublicKeyIssue. */
async function rowOf(line: string, chosen: boolean): Promise<KeyRow | null> {
  const parts = sshPublicKeyIssue(line) === null ? sshPublicKeyParts(line) : null;
  if (parts === null) return null;
  return {
    line,
    type: parts.type,
    fingerprint: await fingerprintOf(parts.blob),
    comment: parts.comment,
    chosen,
  };
}

export const nodeChoiceOf = (node: ProvisionNode): NodeChoice =>
  node === null ? 'none' : node.source === 'archive' ? 'archive' : `nodesource-${node.major}`;

export function nodeOf(choice: NodeChoice): ProvisionNode {
  if (choice === 'none') return null;
  if (choice === 'archive') return { source: 'archive' };
  return { source: 'nodesource', major: Number(choice.slice('nodesource-'.length)) };
}

/** NodeSource 24 and 22, the archive and none; a recorded major besides those first. */
export function nodeChoices(current: NodeChoice): NodeChoice[] {
  const offered: NodeChoice[] = ['nodesource-24', 'nodesource-22', 'archive', 'none'];
  return offered.includes(current) ? offered : [current, ...offered];
}

/** The form, from the profile the Server records, else the suggestion; each of the login's keys once. */
export async function draftOf(check: ProvisionCheck): Promise<ProfileDraft> {
  const start = check.profile ?? check.suggested;
  const wanted = (await Promise.all(start.authorizedKeys.map((line) => rowOf(line, true)))).filter(
    (row): row is KeyRow => row !== null,
  );
  const chosen = new Set(wanted.map((row) => row.fingerprint));
  const keys: KeyRow[] = [];
  for (const key of check.loginKeys) {
    const offered = key.offered && key.line !== null;
    if (keys.some((row) => row.fingerprint === key.fingerprint && (row.line !== null) === offered)) continue;
    keys.push({
      line: offered ? key.line : null,
      type: key.type,
      fingerprint: key.fingerprint,
      comment: key.comment,
      chosen: offered && chosen.has(key.fingerprint),
    });
  }
  for (const row of wanted)
    if (!keys.some((key) => key.line !== null && key.fingerprint === row.fingerprint)) keys.push(row);
  return {
    php: [...start.php],
    cliDefault: start.cliDefault,
    database: start.database,
    redis: start.redis,
    node: nodeChoiceOf(start.node),
    deployUser: start.deployUser,
    keys,
    rootLogin: start.rootLogin,
    swapMiB: String(start.swapMiB),
    timezone: start.timezone,
    unattendedUpgrades: start.unattendedUpgrades,
    fail2ban: start.fail2ban,
  };
}

/** The versions with `version` turned on or off, the CLI default kept among them (the newest when it goes). */
export function withPhp(
  draft: Pick<ProfileDraft, 'php' | 'cliDefault'>,
  version: string,
  on: boolean,
): Pick<ProfileDraft, 'php' | 'cliDefault'> {
  const php = on
    ? [...new Set([...draft.php, version])].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
    : draft.php.filter((v) => v !== version);
  return {
    php,
    cliDefault: php.includes(draft.cliDefault) ? draft.cliDefault : (php.at(-1) ?? draft.cliDefault),
  };
}

const numberOf = (text: string): number => (/^\d{1,6}$/.test(text.trim()) ? Number(text.trim()) : Number.NaN);

/**
 * The profile the form says, by the contract's own schema, or the first field it gets wrong. A profile with no
 * chosen key is refused here too: deploy.provision.plan would refuse it (`noAuthorizedKeys`).
 */
export function profileOf(draft: ProfileDraft): { profile: ProvisionProfile } | { field: ProfileField } {
  const authorizedKeys = draft.keys.flatMap((key) => (key.chosen && key.line !== null ? [key.line] : []));
  if (authorizedKeys.length === 0) return { field: 'authorizedKeys' };
  const parsed = ProvisionProfileSchema.safeParse({
    version: 1,
    php: draft.php,
    cliDefault: draft.cliDefault,
    database: draft.database,
    redis: draft.redis,
    node: nodeOf(draft.node),
    deployUser: draft.deployUser.trim(),
    authorizedKeys,
    rootLogin: draft.rootLogin,
    swapMiB: numberOf(draft.swapMiB),
    timezone: draft.timezone.trim(),
    unattendedUpgrades: draft.unattendedUpgrades,
    fail2ban: draft.fail2ban,
  });
  if (parsed.success) return { profile: parsed.data };
  const field = parsed.error.issues[0]?.path[0];
  return { field: (PROFILE_FIELDS as readonly unknown[]).includes(field) ? (field as ProfileField) : 'php' };
}

/** What adding a pasted key does: a new chosen row, a row the list has already, or why it can't. */
export type KeyToAdd = { row: KeyRow } | { existing: number } | { issue: SshPublicKeyIssue | 'tooMany' };

/** A pasted key line, checked with the contract's rules (no options, an allowed type and size) before it joins. */
export async function keyToAdd(rows: readonly KeyRow[], text: string): Promise<KeyToAdd> {
  const line = text.trim();
  const issue = sshPublicKeyIssue(line);
  const row = issue === null ? await rowOf(line, true) : null;
  if (row === null) return { issue: issue ?? 'format' };
  const existing = rows.findIndex((key) => key.line !== null && key.fingerprint === row.fingerprint);
  if (existing !== -1) return { existing };
  if (rows.filter((key) => key.chosen).length >= PROVISION_KEYS_MAX) return { issue: 'tooMany' };
  return { row };
}
