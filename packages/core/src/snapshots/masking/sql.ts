import { randomBytes, randomInt } from 'node:crypto';

import type { MaskingFunction } from '@suite/contracts';
import type { Dialect } from '@suite/driver-api';

import { columnKind, type ColumnKind } from './rules';

// The masking functions as SQL (capture and snapshot design §13.2, WP 13.19c, the #352 note), per dialect: Postgres,
// and MySQL with MariaDB. The core writes every expression; the project file only picks one of the nine functions,
// and names go through quoteIdentifier. A NULL stays NULL.
//
// `<h>` is a hash of the column's own value with the clone's salt (beyond §13.2, which hashes the row's key): equal
// values mask the same, so a join on a masked email still matches, a keyless table masks too, and MySQL's
// left-to-right SET order can't change a result, as each expression reads only its own column.
//
// The salt and the date shift are made for the clone and live in core memory with its plan. The job sets them in
// session variables with one statement, which the plan and the gate show with placeholders (setterSql(engine, null)):
// neither the renderer nor the gate's confirmation ever holds them, and every other statement is the same text shown
// and run.

export interface CloneSecrets {
  /** 128 bits, as hex. */
  salt: string;
  /** Days, 1 to 365 either way. */
  shift: number;
}

export const newSecrets = (): CloneSecrets => ({
  salt: randomBytes(16).toString('hex'),
  shift: randomInt(1, 366) * (randomInt(0, 2) === 0 ? -1 : 1),
});

export type CloneEngine = 'postgres' | 'mysql' | 'mariadb';

export interface MaskedColumn {
  column: string;
  fn: MaskingFunction;
  /** information_schema's data_type. */
  type: string;
}

type Quoting = Pick<Dialect, 'quoteIdentifier'>;

const SALT = { postgres: "current_setting('suite.masking_salt')", mysql: '@suite_masking_salt' } as const;
const SHIFT = {
  postgres: "current_setting('suite.masking_shift')::int",
  mysql: '@suite_masking_shift',
} as const;
const family = (engine: CloneEngine): 'postgres' | 'mysql' => (engine === 'postgres' ? 'postgres' : 'mysql');

/** The statement that sets the clone's salt and shift on the session; with no secrets, as the plan shows it. */
export function setterSql(engine: CloneEngine, secrets: CloneSecrets | null): string {
  // Both are {brand}'s own: hex and an integer, never anyone's text.
  const salt = secrets === null ? '<salt>' : secrets.salt;
  const shift = secrets === null ? '<shift>' : String(secrets.shift);
  return family(engine) === 'postgres'
    ? `SELECT set_config('suite.masking_salt', '${salt}', false), set_config('suite.masking_shift', '${shift}', false)`
    : `SET @suite_masking_salt = '${salt}', @suite_masking_shift = '${shift}'`;
}

/**
 * What `text` writes into a column that holds no text (rules.ts CONSTANT_KINDS): a constant of its own type, and how to
 * tell a value is it. A secret NOT NULL column of any of these types is masked, never refused (the review of #381).
 */
function constantOf(
  engine: CloneEngine,
  kind: ColumnKind,
): { value: string; is: (q: string) => string } | null {
  const pg = family(engine) === 'postgres';
  switch (kind) {
    case 'number':
      return { value: '0', is: (q) => `${q} = 0` };
    case 'boolean':
      return pg ? { value: 'false', is: (q) => `${q} = false` } : { value: '0', is: (q) => `${q} = 0` };
    case 'binary':
      return pg
        ? { value: "''::bytea", is: (q) => `octet_length(${q}) = 0` }
        : { value: "''", is: (q) => `LENGTH(${q}) = 0` };
    case 'uuid':
      return {
        value: "'00000000-0000-0000-0000-000000000000'",
        is: (q) => `${q}::text = '00000000-0000-0000-0000-000000000000'`,
      };
    case 'json':
      return { value: "'{}'", is: (q) => (pg ? `${q}::text = '{}'` : `CAST(${q} AS CHAR) = '{}'`) };
    case 'date':
      return { value: "'1970-01-01'", is: (q) => `${q} = '1970-01-01'` };
    case 'timestamp':
      return { value: "'1970-01-01 00:00:00'", is: (q) => `${q} = '1970-01-01 00:00:00'` };
    default:
      return null;
  }
}

/** The function's new value for column `q`, as SQL. */
function expression(engine: CloneEngine, q: string, masked: MaskedColumn): string {
  const pg = family(engine) === 'postgres';
  const salt = SALT[family(engine)];
  // MySQL and MariaDB hash bytes, so no collation stands between the salt and the value (the review of #381).
  const bytes = (text: string) => `CAST(${text} AS BINARY)`;
  const salted = pg ? `${salt} || ${q}::text` : `CONCAT(${bytes(salt)}, ${bytes(q)})`;
  const h = pg ? `md5(${salted})` : `MD5(${salted})`;
  /** The first byte of `<h>` as a number, 0 to 255. */
  const byte = pg ? `('x' || left(${h}, 2))::bit(8)::int` : `CONV(LEFT(${h}, 2), 16, 10)`;
  const concat = (...parts: string[]) => (pg ? parts.join(' || ') : `CONCAT(${parts.join(', ')})`);
  const left = (text: string, n: number) => (pg ? `left(${text}, ${n})` : `LEFT(${text}, ${n})`);
  const kind = columnKind(masked.type);
  switch (masked.fn) {
    case 'email':
      return concat("'user-'", left(h, 12), "'@example.test'");
    case 'name':
      return concat("'Person '", left(h, 12));
    case 'phone':
      return concat(
        "'+1 555 01'",
        pg ? `lpad((${byte} % 100)::text, 2, '0')` : `LPAD(${byte} % 100, 2, '0')`,
      );
    case 'text':
      return constantOf(engine, kind)?.value ?? "'[masked]'";
    case 'hash':
      return pg
        ? `left(encode(sha256(convert_to(${salted}, 'UTF8')), 'hex'), 16)`
        : `LEFT(SHA2(${salted}, 256), 16)`;
    case 'date':
      if (!pg) return `${q} + INTERVAL ${SHIFT.mysql} DAY`;
      return kind === 'date' ? `${q} + ${SHIFT.postgres}` : `${q} + make_interval(days => ${SHIFT.postgres})`;
    case 'ip': {
      const ip = concat("'192.0.2.'", pg ? `(${byte})::text` : byte);
      return pg && (kind === 'inet' || kind === 'cidr') ? `(${ip})::${kind}` : ip;
    }
    case 'null':
      return 'NULL';
    case 'keep':
      return q;
  }
}

/** One UPDATE that masks every masked column of `table` (already quoted and qualified), NULLs kept. */
export function updateSql(
  engine: CloneEngine,
  dialect: Quoting,
  table: string,
  masked: readonly MaskedColumn[],
): string {
  const sets = masked
    .filter((column) => column.fn !== 'keep')
    .map((column) => {
      const q = dialect.quoteIdentifier(column.column);
      if (column.fn === 'null') return `${q} = NULL`;
      return `${q} = CASE WHEN ${q} IS NULL THEN NULL ELSE ${expression(engine, q, column)} END`;
    });
  return `UPDATE ${table} SET ${sets.join(', ')}`;
}

/** What a masked value must look like afterwards (no backslashes, so each reads the same in every dialect). */
export const CHECK_PATTERNS = {
  email: '^user-[0-9a-f]{12}@example[.]test$',
  name: '^Person [0-9a-f]{12}$',
  phone: '^[+]1 555 01[0-9]{2}$',
  hash: '^[0-9a-f]{16}$',
  // inet's text has its /32.
  ip: '^192[.]0[.]2[.][0-9]{1,3}(/32)?$',
} as const;

/**
 * §13.3 step 4: a count of the column's values that don't look masked, which must be 0. None for `date` (a shifted
 * date looks like any other) or `keep`.
 */
export function checkSql(
  engine: CloneEngine,
  dialect: Quoting,
  table: string,
  masked: MaskedColumn,
): string | null {
  const q = dialect.quoteIdentifier(masked.column);
  const pg = family(engine) === 'postgres';
  const from = `SELECT count(*) FROM ${table} WHERE ${q} IS NOT NULL`;
  switch (masked.fn) {
    case 'date':
    case 'keep':
      return null;
    case 'null':
      return from;
    case 'text': {
      const constant = constantOf(engine, columnKind(masked.type));
      return constant
        ? `${from} AND NOT (${constant.is(q)})`
        : `${from} AND NOT (${pg ? `${q}::text` : q} = '[masked]')`;
    }
    default: {
      const pattern = CHECK_PATTERNS[masked.fn];
      return pg
        ? `${from} AND NOT (${q}::text ~ '${pattern}')`
        : `${from} AND NOT (${q} REGEXP '${pattern}')`;
    }
  }
}
