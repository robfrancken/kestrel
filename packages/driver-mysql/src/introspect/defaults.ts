import type { Flavor } from '../flavor';

// Column defaults, generated expressions and checks (WP 1.2 item 9). information_schema reports them differently
// per flavour, so both are normalized to the SQL text MariaDB already uses:
// - MySQL gives a literal default raw (it's) and marks expression defaults DEFAULT_GENERATED; MariaDB quotes
//   literals with backslash escapes ('it''s') and writes 'NULL' for DEFAULT NULL.
// - MySQL escapes the quotes of expressions (\') and adds charset introducers (_utf8mb4'x'), and wraps generated
//   expressions and checks in one more pair of parentheses.
// - Binary literals become X'…' (MySQL 0x…, MariaDB 10.11 'ab', 11.8 x'…'); CURRENT_TIMESTAMP is upper-cased.

const NUMERIC = new Set([
  'tinyint',
  'smallint',
  'mediumint',
  'int',
  'integer',
  'bigint',
  'decimal',
  'numeric',
  'float',
  'double',
  'real',
  'year',
]);
const BINARY = new Set(['binary', 'varbinary', 'tinyblob', 'blob', 'mediumblob', 'longblob']);

const CURRENT_TIMESTAMP = /^(?:current_timestamp|now|localtime|localtimestamp)(?:\((\d*)\))?$/i;

function currentTimestamp(text: string): string | null {
  const match = CURRENT_TIMESTAMP.exec(text.trim());
  if (!match) return null;
  return match[1] ? `CURRENT_TIMESTAMP(${match[1]})` : 'CURRENT_TIMESTAMP';
}

/** A string literal the way MariaDB writes one: quotes doubled, backslash escapes for \, NUL, CR, LF and ^Z. */
function quote(value: string): string {
  // eslint-disable-next-line no-control-regex -- NUL and ^Z are exactly what needs escaping
  const body = value.replace(/[\\'\0\n\r\x1a]/g, (c) => {
    switch (c) {
      case "'":
        return "''";
      case '\0':
        return '\\0';
      case '\n':
        return '\\n';
      case '\r':
        return '\\r';
      case '\x1a':
        return '\\Z';
      default:
        return '\\\\';
    }
  });
  return `'${body}'`;
}

const ESCAPES: Record<string, string> = { '0': '\0', n: '\n', r: '\r', t: '\t', Z: '\x1a', b: '\b' };

/** The value of a MariaDB-quoted literal ('it''s', 'a\\b'), or null when `text` isn't one. */
function unquote(text: string): string | null {
  if (text.length < 2 || !text.startsWith("'") || !text.endsWith("'")) return null;
  let out = '';
  for (let i = 1; i < text.length - 1; i++) {
    const c = text[i] ?? '';
    if (c === "'" && text[i + 1] === "'") {
      out += "'";
      i++;
    } else if (c === '\\' && i + 1 < text.length - 1) {
      const next = text[++i] ?? '';
      out += ESCAPES[next] ?? next;
    } else out += c;
  }
  return out;
}

const hex = (bytes: Buffer): string => `X'${bytes.toString('hex')}'`;

function binaryDefault(flavor: Flavor, raw: string): string {
  if (/^0x[0-9a-f]*$/i.test(raw)) return hex(Buffer.from(raw.slice(2), 'hex'));
  const hexLiteral = /^x'([0-9a-f]*)'$/i.exec(raw);
  if (hexLiteral) return hex(Buffer.from(hexLiteral[1] ?? '', 'hex'));
  const value = flavor === 'mariadb' ? (unquote(raw) ?? raw) : raw;
  return hex(Buffer.from(value, 'utf8'));
}

/** Removes MySQL's \' escapes and charset introducers (_utf8mb4'…'), leaving string contents alone. */
function cleanMysqlExpression(text: string): string {
  const unescaped = text.replace(/\\(.)/g, '$1');
  let out = '';
  let inString = false;
  for (let i = 0; i < unescaped.length; i++) {
    const c = unescaped[i] ?? '';
    if (inString) {
      out += c;
      if (c === '\\') out += unescaped[++i] ?? '';
      else if (c === "'") {
        if (unescaped[i + 1] === "'") out += unescaped[++i] ?? '';
        else inString = false;
      }
      continue;
    }
    if (c === "'") inString = true;
    else if (c === '_' && !/[\w`$]/.test(out.slice(-1))) {
      const introducer = /^_[a-z0-9]+(?=')/i.exec(unescaped.slice(i));
      if (introducer) {
        i += introducer[0].length - 1;
        continue;
      }
    }
    out += c;
  }
  return out;
}

/** True when the first character's parenthesis closes at the last character. */
function wrapped(text: string): boolean {
  if (!text.startsWith('(') || !text.endsWith(')')) return false;
  let depth = 0;
  let inString: string | null = null;
  for (let i = 0; i < text.length; i++) {
    const c = text[i] ?? '';
    if (inString) {
      if (c === '\\') i++;
      else if (c === inString) inString = null;
      continue;
    }
    if (c === "'" || c === '"' || c === '`') inString = c;
    else if (c === '(') depth++;
    else if (c === ')' && --depth === 0) return i === text.length - 1;
  }
  return false;
}

/** A generated-column expression or check clause, in MariaDB's form. */
export function normalizeExpression(flavor: Flavor, text: string): string {
  if (flavor === 'mariadb') return text;
  const clean = cleanMysqlExpression(text).trim();
  return wrapped(clean) ? clean.slice(1, -1) : clean;
}

/**
 * `COLUMN_DEFAULT` as SQL text, or null for none (including DEFAULT NULL). `extra` is `EXTRA`, `dataType` is
 * `DATA_TYPE`.
 */
export function normalizeDefault(
  flavor: Flavor,
  raw: string | null,
  extra: string,
  dataType: string,
): string | null {
  if (raw === null || generatedOf(extra)) return null;
  const type = dataType.toLowerCase();
  if (flavor === 'mariadb') {
    if (raw === 'NULL') return null;
    if (BINARY.has(type)) return binaryDefault(flavor, raw);
    return currentTimestamp(raw) ?? raw;
  }
  if (/\bDEFAULT_GENERATED\b/i.test(extra)) {
    const expression = cleanMysqlExpression(raw);
    return currentTimestamp(expression) ?? expression;
  }
  if (NUMERIC.has(type) || type === 'bit') return raw;
  if (BINARY.has(type)) return binaryDefault(flavor, raw);
  return quote(raw);
}

/** `ON UPDATE CURRENT_TIMESTAMP[(n)]` from `EXTRA`, normalized; null when there is none. */
export function onUpdateOf(extra: string): string | null {
  const match = /\bon update (\S+)/i.exec(extra);
  return match ? currentTimestamp(match[1] ?? '') : null;
}

/** Generated columns: `VIRTUAL GENERATED` or `STORED GENERATED` (MariaDB also `PERSISTENT GENERATED`). */
export function generatedOf(extra: string): { stored: boolean } | null {
  const match = /\b(VIRTUAL|STORED|PERSISTENT) GENERATED\b/i.exec(extra);
  return match ? { stored: (match[1] ?? '').toUpperCase() !== 'VIRTUAL' } : null;
}

/** The values of an `enum(…)` or `set(…)` COLUMN_TYPE; null for other types. */
export function parseEnumValues(columnType: string): string[] | null {
  const match = /^(?:enum|set)\(([\s\S]*)\)$/i.exec(columnType.trim());
  if (!match) return null;
  const body = match[1] ?? '';
  const values: string[] = [];
  const literal = /'((?:[^'\\]|''|\\.)*)'/g;
  for (let m = literal.exec(body); m; m = literal.exec(body)) values.push(unquote(m[0]) ?? '');
  return values;
}
