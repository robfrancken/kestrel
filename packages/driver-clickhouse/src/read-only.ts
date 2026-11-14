import { suiteError } from '@suite/contracts';
import { classify, sideEffectCalls, tokenize, type Token } from '@suite/sql-tools';

import { unquote } from './state';

// Layer 1 of a read-only session (WP 5.5 plan §2.11): before anything is sent, the statement must be a read or a
// session statement that doesn't turn read-only off, and it may call no table function that reaches outside the
// server. Layer 2 is the server's: every request of a read-only session carries `readonly = 2`. Reads with outside
// calls pass the server under `readonly = 2`, so this layer refuses them, by the static list sql-tools keeps and by the
// server's own list of table functions it marks `allow_readonly = 0` (loaded at connect), which catches names the
// static list misses.

const STATIC = sideEffectCalls('clickhouse');
const NAMES = new Set(STATIC.filter((name) => !name.endsWith('*')));
const PREFIXES = STATIC.filter((name) => name.endsWith('*')).map((name) => name.slice(0, -1));

const refused = (message: string) =>
  suiteError('READ_ONLY_VIOLATION', message, {
    hint: 'This connection is read-only. Turn read-only off to run it.',
  });

const isName = (token: Token): boolean =>
  token.type === 'identifier' || token.type === 'keyword' || token.type === 'quotedIdentifier';

/** Every name called (`name(`) or named as an engine (`ENGINE = name`), lower-cased. */
function calledNames(sql: string): string[] {
  const tokens = tokenize(sql, 'clickhouse').filter((t) => t.type !== 'whitespace' && t.type !== 'comment');
  const names: string[] = [];
  tokens.forEach((token, i) => {
    if (!isName(token)) return;
    const called = tokens[i + 1]?.text === '(';
    const engine = tokens[i - 1]?.text === '=' && tokens[i - 2]?.text.toUpperCase() === 'ENGINE';
    if (called || engine) names.push(unquote(token.text).toLowerCase());
  });
  return names;
}

const reachesOutside = (name: string, outside: ReadonlySet<string>): boolean =>
  outside.has(name) || NAMES.has(name) || PREFIXES.some((prefix) => name.startsWith(prefix));

export function assertReadOnlyAllowed(sql: string, outside: ReadonlySet<string>): void {
  const { kind, reasons } = classify(sql, 'clickhouse');
  if (kind !== 'read' && kind !== 'session')
    throw refused('This ClickHouse connection is read-only: only reads and session settings are sent.');
  if (reasons.includes('disablesReadOnly'))
    throw refused('This ClickHouse connection is read-only, and this statement would turn that off.');
  const outsideCall = calledNames(sql).find((name) => reachesOutside(name, outside));
  if (outsideCall !== undefined)
    throw refused(`This ClickHouse connection is read-only, and ${outsideCall} reaches outside the server.`);
}
