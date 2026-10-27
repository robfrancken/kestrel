import type { DatabaseMasking, MaskingFunction, SnapshotPlan } from '@suite/contracts';

import { hasRun, isSecretColumn, isSessionTable, wordsOf } from '../rows/secret';
import { refusal } from '../targets';

// Which of a clone's columns are masked, and why (capture and snapshot design §13.1, WP 13.19c):
// 0. a framework's session table (rows/secret.ts): emptied in the staging database, every row a secret;
// 1. secret columns (rows/secret.ts, shared with the step diff), always, whatever the rules say: `text`, or NULL when
//    the column allows it, so a clone never carries a usable hash or token;
// 2. the team's rules in the project file's `database.masking` (a table's column, then a column of that name in any
//    table; `keep` turns a detected column off), looked up as own properties only;
// 3. names, as whole words of the column's name (and `name` alone only on tables of people), with the #352 note's
//    username, user_name and login;
// 4. Postgres's network types.
// What a column gets when its type can't take the function (the review of #381): a secret, NULL or a constant of its
// own type; a name match (`email_verified`, `login_count`, `city_id`), nothing, listed to check by hand; a rule, NULL
// when the column takes it, else the plan is refused (`maskingIncomplete`), which the project file can fix. Text and
// JSON columns of a table that has masked columns but aren't masked themselves are listed to check by hand too: free
// text can hold what no rule finds.

export interface SourceColumn {
  name: string;
  /** information_schema's data_type (a user-defined type's own name). */
  type: string;
  nullable: boolean;
}

export interface SourceTable {
  schema: string;
  name: string;
  columns: SourceColumn[];
}

export type Masked = SnapshotPlan['masking'][number];

/** §13.1 item 2: names as whole words of a column's name, and the function each gets. */
const NAMES: readonly (readonly [string, MaskingFunction])[] = [
  ['email', 'email'],
  ['phone', 'phone'],
  ['mobile', 'phone'],
  ['first_name', 'name'],
  ['last_name', 'name'],
  ['full_name', 'name'],
  ['username', 'name'],
  ['user_name', 'name'],
  ['login', 'name'],
  ['address', 'text'],
  ['street', 'text'],
  ['postcode', 'text'],
  ['zip', 'text'],
  ['city', 'text'],
  ['birth', 'date'],
  ['dob', 'date'],
  ['ip_address', 'ip'],
  ['ip', 'ip'],
  ['iban', 'hash'],
  ['card', 'hash'],
  ['ssn', 'hash'],
  ['tax_id', 'hash'],
  ['passport', 'hash'],
];
/** `name` alone is a person's name only on tables like these. */
const PEOPLE = /^(?:users?|customers?|people|persons?|contacts?|members?)$/i;

export type ColumnKind =
  | 'text'
  | 'date'
  | 'timestamp'
  | 'inet'
  | 'cidr'
  | 'network'
  | 'json'
  | 'number'
  | 'boolean'
  | 'binary'
  | 'uuid'
  | 'other';

const KINDS: Record<string, ColumnKind> = {
  // Postgres, then MySQL and MariaDB.
  text: 'text',
  'character varying': 'text',
  character: 'text',
  citext: 'text',
  varchar: 'text',
  char: 'text',
  tinytext: 'text',
  mediumtext: 'text',
  longtext: 'text',
  date: 'date',
  'timestamp without time zone': 'timestamp',
  'timestamp with time zone': 'timestamp',
  timestamp: 'timestamp',
  datetime: 'timestamp',
  inet: 'inet',
  cidr: 'cidr',
  macaddr: 'network',
  macaddr8: 'network',
  json: 'json',
  jsonb: 'json',
  smallint: 'number',
  integer: 'number',
  bigint: 'number',
  numeric: 'number',
  decimal: 'number',
  real: 'number',
  'double precision': 'number',
  int: 'number',
  tinyint: 'number',
  mediumint: 'number',
  float: 'number',
  double: 'number',
  boolean: 'boolean',
  bytea: 'binary',
  binary: 'binary',
  varbinary: 'binary',
  tinyblob: 'binary',
  blob: 'binary',
  mediumblob: 'binary',
  longblob: 'binary',
  uuid: 'uuid',
};

export const columnKind = (type: string): ColumnKind => KINDS[type.toLowerCase()] ?? 'other';

/** The kinds each function writes into. `null` and `keep` take any column. */
const FITS: Record<Exclude<MaskingFunction, 'null' | 'keep'>, readonly ColumnKind[]> = {
  email: ['text'],
  name: ['text'],
  phone: ['text'],
  text: ['text'],
  hash: ['text'],
  ip: ['text', 'inet', 'cidr'],
  date: ['date', 'timestamp'],
};
/**
 * Kinds `text` writes a constant of the column's own type into (sql.ts): a secret or a rule's `text` on a column that
 * holds no text (the review of #381), so a NOT NULL secret of any of these types never refuses the clone.
 */
export const CONSTANT_KINDS: ReadonlySet<ColumnKind> = new Set([
  'number',
  'boolean',
  'binary',
  'uuid',
  'json',
  'date',
  'timestamp',
]);

/** A rule by name, as an own property only: a column named `constructor` is not Object's. */
const own = <T>(record: Record<string, T> | undefined, key: string): T | undefined =>
  record !== undefined && Object.hasOwn(record, key) ? record[key] : undefined;

function byName(table: string, column: string): MaskingFunction | null {
  if (PEOPLE.test(table) && column.toLowerCase() === 'name') return 'name';
  // Words as the step diff splits them (rows/secret.ts): camelCase too, so `firstName` is a first name.
  const words = wordsOf(column);
  return NAMES.find(([entry]) => hasRun(words, wordsOf(entry)))?.[1] ?? null;
}

function byType(kind: ColumnKind): MaskingFunction | null {
  if (kind === 'inet' || kind === 'cidr') return 'ip';
  // No function writes a MAC address: NULL for a column that takes it.
  return kind === 'network' ? 'null' : null;
}

const fits = (fn: MaskingFunction, kind: ColumnKind): boolean =>
  fn === 'null' || fn === 'keep' || FITS[fn].includes(kind);

/** Masked with `fn`, left to check by hand, or refused (null). */
type Resolved = { fn: MaskingFunction } | 'byHand' | null;

/** What a column the rules ask for gets, by why they ask (the review of #381). */
function resolve(want: { fn: MaskingFunction; reason: Masked['reason'] }, column: SourceColumn): Resolved {
  const kind = columnKind(column.type);
  switch (want.reason) {
    case 'secret':
      // NULL, else `[masked]`, or a constant of the column's own type.
      if (column.nullable) return { fn: 'null' };
      return kind === 'text' || CONSTANT_KINDS.has(kind) ? { fn: 'text' } : null;
    case 'rule': {
      // §13.2: `null` masks a NOT NULL column with `text`. The project file can fix a rule its type can't take.
      const fn = want.fn === 'null' && !column.nullable ? 'text' : want.fn;
      if (fits(fn, kind) || (fn === 'text' && CONSTANT_KINDS.has(kind))) return { fn };
      return column.nullable ? { fn: 'null' } : null;
    }
    case 'name':
      // A name that only looks like one (`email_verified`, `login_count`, `city_id`): the user decides.
      return fits(want.fn, kind) ? { fn: want.fn } : 'byHand';
    case 'type':
      return want.fn !== 'null' || column.nullable ? { fn: want.fn } : 'byHand';
  }
}

function wanted(table: SourceTable, column: SourceColumn, rules: readonly DatabaseMasking[]) {
  if (isSecretColumn(column.name)) return { fn: 'null', reason: 'secret' } as const;
  const ruled = rules
    .map((rule) => own(own(rule.tables, table.name), column.name) ?? own(rule.columns, column.name))
    .find((fn) => fn !== undefined);
  if (ruled !== undefined) return { fn: ruled, reason: 'rule' } as const;
  if (rules.some((rule) => rule.keep?.includes(`${table.name}.${column.name}`))) return null;
  const named = byName(table.name, column.name);
  if (named) return { fn: named, reason: 'name' } as const;
  const typed = byType(columnKind(column.type));
  return typed ? ({ fn: typed, reason: 'type' } as const) : null;
}

/** The session tables among `tables`, which the clone empties rather than masks. */
export const sessionTables = (tables: readonly SourceTable[]): string[] =>
  tables
    .filter((table) =>
      isSessionTable(
        table.name,
        table.columns.map((column) => column.name),
      ),
    )
    .map((table) => table.name);

/** The masking table of a clone of `tables`, and the text and JSON columns no rule names; session tables aside. */
export function maskingOf(
  tables: readonly SourceTable[],
  rules: readonly DatabaseMasking[],
): Pick<SnapshotPlan, 'masking' | 'checkByHand'> {
  const masking: Masked[] = [];
  const checkByHand: SnapshotPlan['checkByHand'] = [];
  const emptied = new Set(sessionTables(tables));
  for (const table of tables) {
    if (emptied.has(table.name)) continue;
    const masked: Masked[] = [];
    const byHand = new Set<string>();
    for (const column of table.columns) {
      const want = wanted(table, column, rules);
      if (want === null) continue;
      const got = resolve(want, column);
      if (got === null)
        throw refusal(
          'maskingIncomplete',
          `${table.name}.${column.name} can’t be masked with ${want.fn}: its type is ${column.type}, and it can’t be NULL`,
          `Name a function its type takes for it in the project file's database.masking, or keep it.`,
        );
      if (got === 'byHand') byHand.add(column.name);
      else if (got.fn !== 'keep')
        masked.push({ table: table.name, column: column.name, fn: got.fn, reason: want.reason });
    }
    masking.push(...masked);
    for (const column of table.columns) {
      const kind = columnKind(column.type);
      const freeText = masked.length > 0 && (kind === 'text' || kind === 'json');
      if (byHand.has(column.name) || (freeText && !masked.some((m) => m.column === column.name)))
        checkByHand.push({ table: table.name, column: column.name });
    }
  }
  return { masking, checkByHand };
}
