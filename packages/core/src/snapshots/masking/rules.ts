import type { DatabaseMasking, MaskingFunction, SnapshotPlan } from '@suite/contracts';

import { isSecretColumn, isSessionTable } from '../rows/secret';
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
// A function the column's type can't take becomes NULL when the column allows it; a NOT NULL column with none that
// fits refuses the plan (`maskingIncomplete`), naming it. Text and JSON columns of a table that has masked columns but
// aren't masked themselves are listed to check by hand: free text can hold what no rule finds.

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

export type ColumnKind = 'text' | 'date' | 'timestamp' | 'inet' | 'cidr' | 'network' | 'json' | 'other';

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

const words = (name: string): string[] => name.toLowerCase().split(/[^a-z0-9]+/);
/** Whether `entry`'s words come in a row among the column name's words. */
function hasWords(column: string, entry: string): boolean {
  const have = words(column);
  const want = words(entry);
  return have.some((_, start) => want.every((word, n) => have[start + n] === word));
}

/** A rule by name, as an own property only: a column named `constructor` is not Object's. */
const own = <T>(record: Record<string, T> | undefined, key: string): T | undefined =>
  record !== undefined && Object.hasOwn(record, key) ? record[key] : undefined;

function byName(table: string, column: string): MaskingFunction | null {
  if (PEOPLE.test(table) && column.toLowerCase() === 'name') return 'name';
  return NAMES.find(([entry]) => hasWords(column, entry))?.[1] ?? null;
}

function byType(kind: ColumnKind): MaskingFunction | null {
  if (kind === 'inet' || kind === 'cidr') return 'ip';
  // No function writes a MAC address: NULL, which fits() gives a nullable column.
  return kind === 'network' ? 'null' : null;
}

/** The function the column gets: `wanted` when its type takes it, else NULL when it allows it; null when neither. */
function fit(wanted: MaskingFunction, column: SourceColumn): MaskingFunction | null {
  if (wanted === 'keep') return 'keep';
  // §13.2: `null` masks a NOT NULL column with `text`.
  const fn = wanted === 'null' && !column.nullable ? 'text' : wanted;
  if (fn === 'null' || FITS[fn].includes(columnKind(column.type))) return fn;
  return column.nullable ? 'null' : null;
}

function wanted(table: SourceTable, column: SourceColumn, rules: readonly DatabaseMasking[]) {
  if (isSecretColumn(column.name))
    return { fn: column.nullable ? 'null' : 'text', reason: 'secret' } as const;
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
    for (const column of table.columns) {
      const want = wanted(table, column, rules);
      if (want === null) continue;
      const fn = fit(want.fn, column);
      if (fn === null)
        throw refusal(
          'maskingIncomplete',
          `${table.name}.${column.name} can’t be masked with ${want.fn}: its type is ${column.type}, and it can’t be NULL`,
          `Name a function its type takes for it in the project file's database.masking, or keep it.`,
        );
      if (fn !== 'keep') masked.push({ table: table.name, column: column.name, fn, reason: want.reason });
    }
    masking.push(...masked);
    if (masked.length === 0) continue;
    for (const column of table.columns) {
      const kind = columnKind(column.type);
      if ((kind === 'text' || kind === 'json') && !masked.some((m) => m.column === column.name))
        checkByHand.push({ table: table.name, column: column.name });
    }
  }
  return { masking, checkByHand };
}
