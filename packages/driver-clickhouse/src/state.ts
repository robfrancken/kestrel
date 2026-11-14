import { suiteError, type SuiteErrorException } from '@suite/contracts';
import { tokenize, type Token } from '@suite/sql-tools';

import { isDriverSetting, SETTING_NAME } from './settings';

// A session's state, kept in the driver (WP 5.5 plan §2.5, Q3). ClickHouse's HTTP interface is stateless without a
// `session_id`, and ClickHouse Cloud keeps one on a replica only with replica-aware routing, so the driver keeps the
// current database (USE), the settings (SET), the role (SET ROLE) and read-only itself, and sends them with every
// request: they survive a load balancer and a reconnect. `interceptOf` reads the statements that change that state, and
// the ones that would need a server session, before anything is sent.

export interface StateInit {
  database: string;
  settings: Map<string, string>;
  readOnly: boolean;
  /** The user's profile `readonly`; 1 is refused at connect. */
  profileReadOnly: 0 | 2;
  /** Whether a request may carry `readonly = 2`: false when the profile's constraints forbid changing it. */
  readsAtReadonly: boolean;
  /** Lower-cased names of the server's table functions with `allow_readonly = 0`. */
  outsideFunctions: ReadonlySet<string>;
}

export class SessionState {
  database: string;
  readonly settings: Map<string, string>;
  role: string | null = null;
  readOnly: boolean;
  readonly profileReadOnly: 0 | 2;
  readonly readsAtReadonly: boolean;
  readonly outsideFunctions: ReadonlySet<string>;

  constructor(init: StateInit) {
    this.database = init.database;
    this.settings = new Map(init.settings);
    this.readOnly = init.readOnly;
    this.profileReadOnly = init.profileReadOnly;
    this.readsAtReadonly = init.readsAtReadonly;
    this.outsideFunctions = init.outsideFunctions;
  }

  /** The zone a DateTime without its own is shown in: the session's `session_timezone`, else the server's. */
  zone(serverZone: string): string {
    const own = this.settings.get('session_timezone');
    return own === undefined || own === '' ? serverZone : own;
  }

  /**
   * One request's URL parameters: the database, the session's settings, then the driver's own (`owned`). `readonly =
   * 2` goes with every read and with every statement of a read-only session (§2.6), unless the profile sets it
   * already or its constraints forbid changing it: the server then stops a read when its request closes, and refuses
   * a write the gate misread.
   */
  requestSettings(owned: Record<string, string>, kind: 'read' | 'other'): Record<string, string> {
    const settings: Record<string, string> = { database: this.database };
    for (const [name, value] of this.settings) settings[name] = value;
    Object.assign(settings, owned);
    if ((kind === 'read' || this.readOnly) && this.profileReadOnly === 0 && this.readsAtReadonly)
      settings.readonly = '2';
    return settings;
  }
}

export type Intercept =
  | { kind: 'use'; name: string }
  /** `pairs` are stored once `send` (the rest of the SET, without `readonly`) succeeds; null sends nothing. */
  | { kind: 'set'; pairs: [string, string][]; readOnly: boolean | null; send: string | null }
  | { kind: 'role'; role: string | null }
  | { kind: 'refuse'; error: SuiteErrorException };

const ESCAPES: Readonly<Record<string, string>> = {
  n: '\n',
  t: '\t',
  r: '\r',
  0: '\0',
  b: '\b',
  f: '\f',
  v: '\v',
};

/** A quoted string or name as ClickHouse reads it: backslash escapes and doubled quotes; `‘…’`, `“…”` and heredocs raw. */
export function unquote(text: string): string {
  const open = text.charAt(0);
  if (open === '‘' || open === '“') return text.slice(1, -1);
  if (open === '$') {
    const tag = text.slice(0, text.indexOf('$', 1) + 1);
    return text.slice(tag.length, -tag.length);
  }
  if (open !== "'" && open !== '"' && open !== '`') return text;
  const body = text.slice(1, -1);
  let out = '';
  for (let i = 0; i < body.length; i++) {
    const char = body.charAt(i);
    if (char === '\\' && i + 1 < body.length) {
      const next = body.charAt(++i);
      const hex = next === 'x' ? /^[0-9A-Fa-f]{2}/.exec(body.slice(i + 1)) : null;
      if (hex) {
        out += String.fromCharCode(parseInt(hex[0], 16));
        i += 2;
      } else out += ESCAPES[next] ?? next;
    } else if (char === open && body.charAt(i + 1) === open) {
      out += char;
      i++;
    } else out += char;
  }
  return out;
}

const refuse = (code: 'UNSUPPORTED' | 'QUERY_ERROR', message: string, hint?: string): Intercept => ({
  kind: 'refuse',
  error: suiteError(code, message, hint === undefined ? {} : { hint }),
});

const isName = (token: Token | undefined): token is Token =>
  token !== undefined &&
  (token.type === 'identifier' || token.type === 'keyword' || token.type === 'quotedIdentifier');
const word = (token: Token | undefined): string =>
  token?.type === 'keyword' || token?.type === 'identifier' ? token.text.toUpperCase() : '';

/** `SET a = 1, b = 'x'`: each pair's name, source text and stored value; null when it isn't that shape. */
function setPairs(sql: string, tokens: Token[]): { name: string; source: string; value: string }[] | null {
  const pairs: { name: string; source: string; value: string }[] = [];
  let at = 1;
  while (at < tokens.length) {
    const name = tokens[at];
    if (!isName(name) || name.type === 'quotedIdentifier' || tokens[at + 1]?.text !== '=') return null;
    let end = at + 2;
    let depth = 0;
    while (end < tokens.length && !(depth === 0 && tokens[end]?.text === ',')) {
      const text = tokens[end]?.text;
      if (text === '(' || text === '[') depth++;
      if (text === ')' || text === ']') depth--;
      end++;
    }
    const value = tokens.slice(at + 2, end);
    const first = value[0];
    const last = value.at(-1);
    if (first === undefined || last === undefined) return null;
    const source = sql.slice(first.start, last.end);
    pairs.push({
      name: name.text,
      source,
      value: value.length === 1 && first.type === 'string' ? unquote(first.text) : source,
    });
    at = end + 1;
  }
  return pairs.length > 0 ? pairs : null;
}

function interceptSet(sql: string, tokens: Token[]): Intercept | null {
  if (word(tokens[1]) === 'ROLE') {
    const role = tokens.slice(2);
    if (role.length === 1 && word(role[0]) === 'DEFAULT') return { kind: 'role', role: null };
    if (role.length === 1 && isName(role[0])) return { kind: 'role', role: unquote(role[0].text) };
    return refuse(
      'QUERY_ERROR',
      'This connection keeps one role: write SET ROLE <name> or SET ROLE DEFAULT.',
    );
  }
  const pairs = setPairs(sql, tokens);
  if (pairs === null) return null;
  let readOnly: boolean | null = null;
  const kept: typeof pairs = [];
  for (const pair of pairs) {
    if (!SETTING_NAME.test(pair.name)) return null;
    if (pair.name.toLowerCase() === 'readonly') {
      const level = Number(pair.value);
      if (!Number.isInteger(level) || level < 0 || level > 2)
        return refuse('QUERY_ERROR', 'readonly is 0, 1 or 2.');
      readOnly = level > 0;
    } else if (isDriverSetting(pair.name))
      return refuse('QUERY_ERROR', `The driver sets ${pair.name} itself.`);
    else kept.push(pair);
  }
  return {
    kind: 'set',
    pairs: kept.map(({ name, value }) => [name, value]),
    readOnly,
    send:
      kept.length === 0 ? null : `SET ${kept.map(({ name, source }) => `${name} = ${source}`).join(', ')}`,
  };
}

const TRANSACTION_WORDS = new Set(['BEGIN', 'COMMIT', 'ROLLBACK']);

/** What the driver does itself with `sql`, one statement, or null when it goes to the server as it is. */
export function interceptOf(sql: string): Intercept | null {
  const tokens = tokenize(sql, 'clickhouse').filter((t) => t.type !== 'whitespace' && t.type !== 'comment');
  const first = word(tokens[0]);
  if (first === 'USE' && tokens.length === 2 && isName(tokens[1]))
    return { kind: 'use', name: unquote(tokens[1].text) };
  if (first === 'SET') return interceptSet(sql, tokens);
  if (TRANSACTION_WORDS.has(first) || (first === 'START' && word(tokens[1]) === 'TRANSACTION'))
    return refuse(
      'UNSUPPORTED',
      'ClickHouse connections have no transactions here: each statement takes effect on its own.',
    );
  if (first === 'CREATE') {
    const next = word(tokens[1]) === 'OR' && word(tokens[2]) === 'REPLACE' ? 3 : 1;
    if (word(tokens[next]) === 'TEMPORARY')
      return refuse(
        'UNSUPPORTED',
        'Temporary tables need a server session, which this connection doesn’t keep.',
        'Create a regular table, or use a subquery or WITH.',
      );
  }
  return null;
}
