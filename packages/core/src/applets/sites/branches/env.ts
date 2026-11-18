import { randomBytes } from 'node:crypto';

import { hasUrlCredentials, isSecretKeyName, suiteError, type BranchPlan } from '@suite/contracts';

// Local sites design §9.1 item 3 and §4.9: a branch's .env is the main checkout's, rewritten line by line so comments,
// order and every other value stay as they were. Only the keys a run changes are read; the plan shows those, and a
// secret-looking key or a URL with a password shows no value at all. Values are written so phpdotenv reads them back
// as given: bare when plain, single-quoted (literal) when that's enough, else double-quoted with \ " $ escaped. A run of
// someone else's code (a fork's pull request) gets a .env of lines the core writes itself: the values of known
// non-secret keys (KEPT_ENV_KEYS) and its own, every other key empty, a new APP_KEY, and no comment or unread line.

/** One key a run sets, or removes (`value` null). */
export interface EnvChange {
  key: string;
  value: string | null;
}

interface Entry {
  key: string;
  value: string;
  /** The entry's first and last line (a quoted value can span lines). */
  first: number;
  last: number;
  exported: boolean;
}

const ASSIGNMENT = /^\s*(export\s+)?([A-Za-z_][A-Za-z0-9_.]*)\s*=\s*(.*)$/;

/** Where `quote` closes in `text` from `from`: a double quote escaped with `\` doesn't. */
function closing(text: string, quote: string, from: number): number {
  for (let i = from; i < text.length; i += 1) {
    if (quote === '"' && text[i] === '\\') i += 1;
    else if (text[i] === quote) return i;
  }
  return -1;
}

const unescape = (value: string): string => value.replace(/\\(["\\$])/g, '$1');

/** Every assignment, with its value as phpdotenv reads it (near enough to compare and show). */
function scan(lines: readonly string[], onStray?: () => void): Entry[] {
  const entries: Entry[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const match = ASSIGNMENT.exec(lines[i]!);
    if (!match) {
      // Neither blank nor a comment: the rest of a value that wasn't quoted (a PEM key, say).
      if (onStray !== undefined && !/^\s*(?:#.*)?$/.test(lines[i]!)) onStray();
      continue;
    }
    const [, exported, key, rest = ''] = match;
    const quote = rest[0];
    let value: string;
    let last = i;
    if (quote === '"' || quote === "'") {
      let body = rest.slice(1);
      let end = closing(body, quote, 0);
      while (end < 0 && last + 1 < lines.length) {
        last += 1;
        const from = body.length + 1;
        body = `${body}\n${lines[last]}`;
        end = closing(body, quote, from);
      }
      const inner = end < 0 ? body : body.slice(0, end);
      value = quote === '"' ? unescape(inner) : inner;
    } else value = rest.startsWith('#') ? '' : rest.replace(/\s+#.*$/, '').trim(); // `KEY= # note` is empty, as phpdotenv reads it
    entries.push({ key: key!, value, first: i, last, exported: exported !== undefined });
    i = last;
  }
  return entries;
}

/**
 * Every key of a .env text with whether its value is empty, in first-seen order, and no value (parity, sites Phase 3
 * plan §3.5): each is dropped as its line is read. The last assignment of a key wins, as it does in a shell.
 */
export function envKeys(text: string): { key: string; empty: boolean }[] | null {
  const keys = new Map<string, boolean>();
  let stray = false;
  for (const { key, value } of scan(text.split(/\r?\n/), () => (stray = true))) keys.set(key, value === '');
  // A value that spans lines unquoted could have lent a key its own text: no key of the file is trusted then.
  return stray ? null : [...keys].map(([key, empty]) => ({ key, empty }));
}

/** The values of `keys` in a .env text; the last assignment of a key wins, as it does in a shell. */
export function envValues<K extends string>(text: string, keys: readonly K[]): Partial<Record<K, string>> {
  const wanted = new Set<string>(keys);
  const found: Partial<Record<K, string>> = {};
  for (const entry of scan(text.split(/\r?\n/)))
    if (wanted.has(entry.key)) found[entry.key as K] = entry.value;
  return found;
}

const PLAIN = /^[A-Za-z0-9_.:/@+,=-]*$/;

/** `KEY=value` as phpdotenv reads it back exactly; a value that would end the line is refused. */
export function envLine(key: string, value: string): string {
  if (/[\r\n\0]/.test(value)) throw suiteError('INVALID_INPUT', `The .env value of ${key} must be one line`);
  if (PLAIN.test(value)) return `${key}=${value}`;
  if (!value.includes("'")) return `${key}='${value}'`;
  return `${key}="${value.replace(/["\\$]/g, '\\$&')}"`;
}

/** `text` with each change applied where its key is (every line of it), and new keys appended at the end. */
export function rewriteEnv(text: string, changes: readonly EnvChange[]): string {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  // A text ending in a newline splits into a last empty line, which stays last.
  const trailing = lines.at(-1) === '' ? lines.pop()! : null;
  const byKey = new Map(changes.map((change) => [change.key, change.value]));
  const entries = new Map(scan(lines).map((entry) => [entry.first, entry]));
  const done = new Set<string>();
  const out: string[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const entry = entries.get(i);
    if (!entry || !byKey.has(entry.key)) {
      out.push(lines[i]!);
      continue;
    }
    const value = byKey.get(entry.key)!;
    done.add(entry.key);
    if (value !== null) out.push(`${entry.exported ? 'export ' : ''}${envLine(entry.key, value)}`);
    i = entry.last;
  }
  for (const [key, value] of byKey) if (!done.has(key) && value !== null) out.push(envLine(key, value));
  return [...out, trailing ?? ''].join(eol);
}

const secret = (key: string, ...values: (string | null)[]): boolean =>
  isSecretKeyName(key) || values.some((value) => value !== null && hasUrlCredentials(value));

/**
 * The keys whose values a run of untrusted code (isUntrustedBranchRun) keeps: Laravel's settings that hold no secret.
 * A trailing `*` stands for every key that starts with the rest. A name rule can't do this: RESEND_KEY, FLARE_KEY and
 * LOG_SLACK_WEBHOOK_URL are secrets whose names don't say so.
 */
export const KEPT_ENV_KEYS: readonly string[] = [
  'APP_NAME',
  'APP_ENV',
  'APP_DEBUG',
  'APP_TIMEZONE',
  'APP_LOCALE*',
  'APP_FALLBACK_LOCALE',
  'APP_FAKER_LOCALE',
  'APP_MAINTENANCE_*',
  'BCRYPT_ROUNDS',
  'LOG_CHANNEL',
  'LOG_STACK',
  'LOG_LEVEL',
  'LOG_DEPRECATIONS_CHANNEL',
  'DB_CONNECTION',
  'SESSION_DRIVER',
  'SESSION_LIFETIME',
  'SESSION_ENCRYPT',
  'SESSION_PATH',
  'BROADCAST_CONNECTION',
  'FILESYSTEM_DISK',
  'QUEUE_CONNECTION',
  'CACHE_STORE',
  'CACHE_PREFIX',
  'MAIL_MAILER',
  'MAIL_FROM_ADDRESS',
  'MAIL_FROM_NAME',
  'VITE_APP_NAME',
];

export const isKeptEnvKey = (key: string): boolean =>
  KEPT_ENV_KEYS.some((kept) => (kept.endsWith('*') ? key.startsWith(kept.slice(0, -1)) : key === kept));

/** The key a run of untrusted code gets a new value for, so a Laravel site boots without the main checkout's. */
const GENERATED_KEY = 'APP_KEY';

/** A Laravel APP_KEY: `base64:` and 32 random bytes. */
export const newAppKey = (): string => `base64:${randomBytes(32).toString('base64')}`;

/** Whether an untrusted run keeps this value: a kept key's, unless it is a URL with a password or spans lines. */
const keeps = (key: string, value: string): boolean =>
  key !== GENERATED_KEY && isKeptEnvKey(key) && !hasUrlCredentials(value) && !/[\r\n\0]/.test(value);

/**
 * The keys a run of untrusted code doesn't get the main checkout's value of, once each: every key with a value other
 * than the kept ones (keeps) and the ones `changes` set, and APP_KEY however it is set, as it gets a new value.
 */
export function withheldKeys(text: string, changes: readonly EnvChange[]): string[] {
  const changed = new Set(changes.map((change) => change.key));
  const keys = scan(text.split(/\r?\n/))
    .filter(
      ({ key, value }) =>
        !changed.has(key) && (key === GENERATED_KEY || (value !== '' && !keeps(key, value))),
    )
    .map((entry) => entry.key);
  return [...new Set(keys)];
}

/**
 * Whether a branch's .env holds the main checkout's value of a key in `withheld` (withheldKeys): a branch site first run
 * as the user's own code, whose .env an update to someone else's code would hand over as it is.
 */
export function holdsWithheld(branchText: string, mainText: string, withheld: readonly string[]): boolean {
  const main = envValues(mainText, withheld);
  const branch = envValues(branchText, withheld);
  return withheld.some((key) => main[key] !== undefined && main[key] !== '' && branch[key] === main[key]);
}

/**
 * The .env a run of untrusted code gets: every assignment of `text` rewritten by the core (`changes` applied, a kept
 * value as it was, APP_KEY new, any other key empty), and its blank lines. A comment (a commented-out password), an
 * inline one, and a line scan can't read (`'X_PASSWORD'=…`, which phpdotenv might) are left out.
 */
export function untrustedEnv(text: string, changes: readonly EnvChange[], appKey = newAppKey): string {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  const entries = scan(lines);
  const read = new Set<number>();
  for (const entry of entries) for (let i = entry.first; i <= entry.last; i += 1) read.add(i);
  const only = lines.filter((line, i) => read.has(i) || line.trim() === '').join(eol);
  const changed = new Set(changes.map((change) => change.key));
  const fresh = appKey();
  // One change per assignment, so rewriteEnv writes every line; for a key set twice, the last one's (as phpdotenv).
  const own = entries
    .filter((entry) => !changed.has(entry.key))
    .map(({ key, value }) => ({
      key,
      value: key === GENERATED_KEY ? fresh : keeps(key, value) ? value : '',
    }));
  return rewriteEnv(only, [...changes, ...own]);
}

const masked = (key: string): BranchPlan['env'][number] => ({ key, from: null, to: null, masked: true });

/** BranchPlanSchema's bound on the rows: a long .env withheld by allow-list shows the first ones. */
const MAX_ROWS = 256;

/**
 * The plan's rows (§4.9): each key the run changes, masked with no values when it looks secret, then each key it
 * withholds (withheldKeys), masked.
 */
export function envRows(
  current: Readonly<Partial<Record<string, string>>>,
  changes: readonly EnvChange[],
  withheld: readonly string[] = [],
): BranchPlan['env'] {
  const changed = changes.flatMap(({ key, value }) => {
    const from = current[key] ?? null;
    if (from === value) return [];
    return [secret(key, from, value) ? masked(key) : { key, from, to: value, masked: false }];
  });
  return [...changed, ...withheld.map(masked)].slice(0, MAX_ROWS);
}
