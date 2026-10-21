import { hasUrlCredentials, isSecretKeyName, suiteError, type BranchPlan } from '@suite/contracts';

// Local sites design §9.1 item 3 and §4.9: a branch's .env is the main checkout's, rewritten line by line so comments,
// order and every other value stay as they were. Only the keys a run changes are read; the plan shows those, and a
// secret-looking key or a URL with a password shows no value at all. Values are written so phpdotenv reads them back
// as given: bare when plain, single-quoted (literal) when that's enough, else double-quoted with \ " $ escaped. A run of
// someone else's code (a fork's pull request) gets every secret-looking value empty instead of the main checkout's.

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
function scan(lines: readonly string[]): Entry[] {
  const entries: Entry[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const match = ASSIGNMENT.exec(lines[i]!);
    if (!match) continue;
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
    } else value = rest.replace(/\s+#.*$/, '').trim();
    entries.push({ key: key!, value, first: i, last, exported: exported !== undefined });
    i = last;
  }
  return entries;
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
 * The keys of a .env text with a secret-looking value (§4.9: the key looks secret, or the value is a URL with a
 * password), once each, other than the keys `changes` set and those already empty: what a run of untrusted code
 * (isUntrustedBranchRun) gets empty.
 */
export function withheldKeys(text: string, changes: readonly EnvChange[]): string[] {
  const changed = new Set(changes.map((change) => change.key));
  const keys = scan(text.split(/\r?\n/))
    .filter((entry) => entry.value !== '' && !changed.has(entry.key) && secret(entry.key, entry.value))
    .map((entry) => entry.key);
  return [...new Set(keys)];
}

/** `changes`, and every key withheldKeys finds in `text` written empty. */
export const withholding = (text: string, changes: readonly EnvChange[]): EnvChange[] => [
  ...changes,
  ...withheldKeys(text, changes).map((key) => ({ key, value: '' })),
];

const masked = (key: string): BranchPlan['env'][number] => ({ key, from: null, to: null, masked: true });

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
  return [...changed, ...withheld.map(masked)];
}
