import {
  CODE_SECRET_KEY_PATTERN,
  type CodeBinding,
  type CodeEntry,
  type CodeRunEvent,
  type CodeValueNode,
} from '@suite/contracts';
import type { SqlDialect, Token } from '@suite/sql-tools';

import { backslashAmbiguous, driverDialect, findPlaceholders } from './placeholders';

// Query-lens design §6.1: what stored runs, the in-memory hour and exports hold, never the live view. Redaction is
// best effort: values under secret-looking keys, Laravel's hidden attributes, PEM private keys, passwords in URLs, and
// bindings whose column looks secret. A run without values keeps its code facts (SQL, timings, origins, statuses,
// writes) only. Both build new objects and leave their input as it was.

const REDACTED = '[redacted]';
const KEY: CodeValueNode = { type: 'redacted', reason: 'key' };
const HIDDEN: CodeValueNode = { type: 'redacted', reason: 'hidden' };
const PATTERN: CodeValueNode = { type: 'redacted', reason: 'pattern' };

/** PEM private keys (`-----BEGIN RSA PRIVATE KEY-----`) and PGP private key blocks. */
const PEM_BEGIN = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----/;
const PEM_BEGINS = new RegExp(PEM_BEGIN.source, 'g');
const PEM_END = /-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----/;
/** A key block, or its start when the text ends first (output arrives in chunks). */
const PEM_BLOCK = new RegExp(`${PEM_BEGIN.source}[\\s\\S]*?(?:${PEM_END.source}|$)`, 'g');

const hasPem = (text: string): boolean => PEM_BEGIN.test(text) || PEM_END.test(text);

/** Where a URL's password starts: after `//user:` or `//:`. */
const URL_USER = /\/\/[^/\s:@]*:/;

/**
 * `scheme://user:password@host` with the password redacted: in each run of text without spaces, from the first
 * `//user:` to the last `@`, so a password with `/` or `@` in it goes whole (an `@` later in the URL takes more
 * along). One pass over the text.
 */
const scrubUrls = (text: string): string =>
  text.includes('@')
    ? text.replace(/\S+/g, (run) => {
        const at = run.lastIndexOf('@');
        const user = at < 0 ? null : URL_USER.exec(run);
        if (!user || user.index + user[0].length > at) return run;
        return `${run.slice(0, user.index + user[0].length)}${REDACTED}${run.slice(at)}`;
      })
    : text;

/**
 * `text` with private keys redacted. `inside`: a key began in an earlier chunk and hasn't ended yet; the result says
 * whether one runs on past this text.
 */
function redactPem(text: string, inside: boolean): { text: string; inside: boolean } {
  if (!inside && !hasPem(text)) return { text, inside };
  let out = text;
  // The end of a key that began in an earlier chunk, or whose start was cut off.
  const end = PEM_END.exec(out);
  if (inside || (end && !PEM_BEGIN.test(out.slice(0, end.index)))) {
    if (!end) return { text: REDACTED, inside: true };
    out = REDACTED + out.slice(end.index + end[0].length);
  }
  const last = [...out.matchAll(PEM_BEGINS)].at(-1);
  return {
    text: out.replace(PEM_BLOCK, REDACTED),
    inside: last !== undefined && !PEM_END.test(out.slice(last.index)),
  };
}

const redactText = (text: string): string => scrubUrls(redactPem(text, false).text);

const secretName = (key: string | number): boolean =>
  typeof key === 'string' && CODE_SECRET_KEY_PATTERN.test(key);

const entries = (items: CodeEntry[]): CodeEntry[] =>
  items.map((entry) => ({ key: entry.key, value: secretName(entry.key) ? KEY : redactNode(entry.value) }));

function redactNode(node: CodeValueNode): CodeValueNode {
  switch (node.type) {
    case 'string': {
      if (hasPem(node.value)) return PATTERN;
      const value = scrubUrls(node.value);
      return value === node.value ? node : { ...node, value };
    }
    case 'array':
    case 'collection':
      return { ...node, items: entries(node.items) };
    case 'object':
      return {
        ...node,
        properties: node.properties.map((property) => ({
          ...property,
          value: secretName(property.name) ? KEY : redactNode(property.value),
        })),
      };
    case 'model': {
      const hidden = new Set(node.hidden ?? []);
      return {
        ...node,
        attributes: node.attributes.map((entry) => ({
          key: entry.key,
          value: hidden.has(String(entry.key))
            ? HIDDEN
            : secretName(entry.key)
              ? KEY
              : redactNode(entry.value),
        })),
        relations: entries(node.relations),
      };
    }
    default:
      return node;
  }
}

/**
 * The bindings with secret-looking columns' values (and PEM keys) redacted and passwords in URLs scrubbed; `redacted`
 * says whether any value was redacted whole.
 */
function redactBindings(
  sql: string,
  bindings: CodeBinding[],
  driver: string | undefined,
): { bindings: CodeBinding[]; redacted: boolean } {
  if (bindings.length === 0) return { bindings, redacted: false };
  const dialect = driverDialect(driver);
  const columns = placeholderColumns(sql, dialect);
  // Placeholders read differently from the bindings, or perhaps from the session (as the inliner refuses): there is no
  // telling which value is which.
  if (columns.length !== bindings.length || backslashAmbiguous(sql, dialect))
    return { bindings: bindings.map(() => REDACTED), redacted: true };
  let redacted = false;
  const out = bindings.map((value, index) => {
    const column = columns[index];
    const secret =
      (column !== null && column !== undefined && CODE_SECRET_KEY_PATTERN.test(column)) ||
      (typeof value === 'string' && hasPem(value));
    if (!secret) return typeof value === 'string' ? scrubUrls(value) : value;
    redacted = true;
    return REDACTED;
  });
  return { bindings: out, redacted };
}

/** What a run's redactor carries from one event to the next. */
interface RedactState {
  /** A private key began in the output and hasn't ended yet. */
  insidePem: boolean;
}

function redactEvent(event: CodeRunEvent, state: RedactState): CodeRunEvent {
  switch (event.type) {
    case 'output': {
      const pem = redactPem(event.text, state.insidePem);
      state.insidePem = pem.inside;
      return { ...event, text: scrubUrls(pem.text) };
    }
    case 'dump':
    case 'result':
      return { ...event, node: redactNode(event.node) };
    case 'query': {
      const { bindings } = redactBindings(event.sql, event.bindings, event.driver);
      return { ...event, bindings };
    }
    case 'exception': {
      const failed = event.query && redactBindings(event.query.sql, event.query.bindings, event.query.driver);
      // Laravel writes the values into a QueryException's message (and PDO into its own).
      const message = (text: string): string => (failed && failed.redacted ? REDACTED : redactText(text));
      return {
        ...event,
        message: message(event.message),
        previous: event.previous.map((previous) => ({ ...previous, message: message(previous.message) })),
        ...(event.query && failed ? { query: { ...event.query, bindings: failed.bindings } } : {}),
      };
    }
    default:
      return event;
  }
}

/**
 * Redacts one run's events, in the order they arrive. Output is redacted as one stream: a key echoed over several
 * chunks is redacted in every one of them, not only in those holding its first and last lines.
 */
export function createRedactor(): (event: CodeRunEvent) => CodeRunEvent {
  const state: RedactState = { insidePem: false };
  return (event) => redactEvent(event, state);
}

/** The events of a run whose values aren't kept: no results, dumps, output, bindings or exception messages. */
export function withoutValues(events: readonly CodeRunEvent[]): CodeRunEvent[] {
  return events.flatMap((event): CodeRunEvent[] => {
    switch (event.type) {
      case 'result':
      case 'dump':
      case 'output':
        return [];
      case 'query':
        return [{ ...event, bindings: [] }];
      case 'exception':
        return [
          {
            ...event,
            message: '',
            previous: event.previous.map((previous) => ({ ...previous, message: '' })),
            ...(event.query ? { query: { ...event.query, bindings: [] } } : {}),
          },
        ];
      default:
        return [event];
    }
  });
}

const COMPARISONS = new Set(['=', '<>', '!=', '<', '>', '<=', '>=', 'LIKE', 'ILIKE']);

const word = (token: Token | undefined): string => token?.text.toUpperCase() ?? '';

/** A column token's name: quotes removed. */
function columnName(token: Token | undefined): string | null {
  if (token?.type === 'quotedIdentifier') return token.text.slice(1, -1);
  return token?.type === 'identifier' || token?.type === 'keyword' ? token.text : null;
}

/** How far back a call's text is read, so each placeholder costs a bounded read. */
const OPERAND_TOKENS = 32;

/**
 * The compared operand ending at `i`, as text to look for a secret name in: a column's name, a JSON key
 * (`"options"->>'api_key'`), or a call's whole text (`json_extract(options, '$."api_key"')`).
 */
function operandText(tokens: Token[], i: number): string | null {
  const token = tokens[i];
  if (token?.type === 'string') return token.text;
  if (token?.text !== ')') return columnName(token);
  let depth = 0;
  let j = i;
  for (; j >= 0 && i - j < OPERAND_TOKENS; j--) {
    if (tokens[j]?.text === ')') depth++;
    else if (tokens[j]?.text === '(' && --depth === 0) break;
  }
  return tokens
    .slice(Math.max(j - 1, 0), i + 1)
    .map((part) => part.text)
    .join(' ');
}

/** `col = ?`, `col like ?`, `set col = ?` and `col in (?, …)`; `t.col` gives `col`; a JSON key or call its text. */
function comparedColumn(tokens: Token[], at: number): string | null {
  let i = at - 1;
  if (tokens[i]?.text === ',' || tokens[i]?.text === '(') {
    while (i >= 0 && (tokens[i]?.text === ',' || tokens[i]?.type === 'parameter')) i--;
    if (tokens[i]?.text !== '(' || word(tokens[i - 1]) !== 'IN') return null;
    i--;
  } else if (!COMPARISONS.has(word(tokens[i]))) return null;
  i--;
  if (word(tokens[i]) === 'NOT') i--;
  return operandText(tokens, i);
}

/**
 * Reads the INSERT (or REPLACE) at `at`: each placeholder in a values row of `insert into t (a, b) values (?, ?),
 * (?, …)` and its column go into `columns`. Returns where reading stopped, so every token is read once.
 */
function readInsert(tokens: Token[], at: number, columns: Map<number, string | null>): number {
  let j = at + 1;
  while (j < tokens.length && tokens[j]?.text !== '(' && !['VALUES', 'SELECT'].includes(word(tokens[j]))) j++;
  if (tokens[j]?.text !== '(') return j;
  const names: Array<string | null> = [];
  for (j++; j < tokens.length && tokens[j]?.text !== ')'; j++)
    if (tokens[j]?.text !== ',') names.push(columnName(tokens[j]));
  j++;
  if (word(tokens[j]) !== 'VALUES' && word(tokens[j]) !== 'VALUE') return j;
  j++;
  while (tokens[j]?.text === '(') {
    let depth = 0;
    let element = 0;
    for (; j < tokens.length; j++) {
      const token = tokens[j] as Token;
      if (token.text === '(') depth++;
      else if (token.text === ')' && --depth === 0) break;
      else if (token.text === ',' && depth === 1) element++;
      else if (token.type === 'parameter') columns.set(j, names[element] ?? null);
    }
    j++;
    if (tokens[j]?.text !== ',') break;
    j++;
  }
  return j;
}

/** Each placeholder in the values rows of an INSERT and the column it binds to. */
function insertColumns(tokens: Token[]): Map<number, string | null> {
  const columns = new Map<number, string | null>();
  for (let i = 0; i < tokens.length; i++)
    if (word(tokens[i]) === 'INSERT' || word(tokens[i]) === 'REPLACE') i = readInsert(tokens, i, columns) - 1;
  return columns;
}

/**
 * For each positional placeholder in `sql`, the column it binds to, or null: `col = ?`, `col in (?, …)`,
 * `insert into t (a, b) values (?, ?), (?, ?)`, `set col = ?`.
 */
export function placeholderColumns(sql: string, dialect: SqlDialect): Array<string | null> {
  const { tokens, positional } = findPlaceholders(sql, dialect);
  const significant: Token[] = [];
  const at = new Map<number, number>();
  tokens.forEach((token, index) => {
    if (token.type === 'whitespace' || token.type === 'comment') return;
    at.set(index, significant.length);
    significant.push(token);
  });
  const inserted = insertColumns(significant);
  return positional.map((index) => {
    const position = at.get(index) as number;
    return inserted.has(position) ? (inserted.get(position) ?? null) : comparedColumn(significant, position);
  });
}
