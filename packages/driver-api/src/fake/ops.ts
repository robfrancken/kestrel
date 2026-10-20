import {
  suiteError,
  type CellValue,
  type EditValue,
  type FilterGroup,
  type SecurityOperation,
  type SortSpec,
  type TableChange,
  type TableDefinition,
} from '@suite/contracts';

// The FakeDriver's statements. Its dialect writes readable SQL followed by one line `-- fake:<json>` that says what
// to do, so the fake engine needs no SQL parser. JSON.stringify never emits a raw newline, so the trailer is always
// the text after the last "\n-- fake:".

/** A table or view inside the session's database. FakeDriver sessions are bound to one database, like Postgres. */
export interface FakeRef {
  schema: string;
  name: string;
}

export type FakeOp =
  | {
      op: 'select';
      ref: FakeRef;
      columns: string[] | null;
      filters: FilterGroup | null;
      sort: SortSpec[];
      limit: number;
      offset: number;
    }
  | { op: 'count'; ref: FakeRef; filters: FilterGroup | null }
  | { op: 'insert'; ref: FakeRef; values: Record<string, EditValue>; returning: boolean }
  | {
      op: 'update';
      ref: FakeRef;
      key: Record<string, CellValue>;
      set: Record<string, EditValue>;
      returning: boolean;
    }
  | { op: 'delete'; ref: FakeRef; key: Record<string, CellValue>; returning: boolean }
  | { op: 'createTable'; table: TableDefinition }
  | { op: 'alterTable'; ref: FakeRef; change: TableChange }
  | { op: 'createView'; ref: FakeRef; of: FakeRef }
  | { op: 'drop'; ref: FakeRef; kind: 'table' | 'view' }
  | { op: 'truncate'; ref: FakeRef }
  | { op: 'rename'; ref: FakeRef; newName: string }
  | { op: 'createSchema'; name: string }
  | { op: 'dropSchema'; name: string }
  | { op: 'createDatabase'; name: string }
  | { op: 'dropDatabase'; name: string }
  | { op: 'generate'; ref: FakeRef; rows: number }
  /** Role and privilege changes; null for a step the fake has nothing to do for (`REASSIGN OWNED`, `DROP OWNED`). */
  | { op: 'security'; operation: SecurityOperation | null; command: string };

const TRAILER = '\n-- fake:';

/** Readable SQL plus the machine-readable trailer. */
export function withOp(readable: string, op: FakeOp): string {
  return `${readable}${TRAILER}${JSON.stringify(op)}`;
}

/** The op in `sql`, or null for plain SQL. Throws QUERY_ERROR when the trailer is damaged. */
export function readOp(sql: string): FakeOp | null {
  const at = sql.lastIndexOf(TRAILER);
  if (at < 0) return null;
  try {
    return JSON.parse(sql.slice(at + TRAILER.length)) as FakeOp;
  } catch {
    throw suiteError('QUERY_ERROR', 'FakeDriver: damaged statement trailer', { engineCode: '42601' });
  }
}

const NAME = '"((?:[^"]|"")+)"';
const BOUND_INSERT = new RegExp(`^\\s*INSERT INTO ${NAME}\\.${NAME} \\(${NAME}\\) VALUES \\(\\?\\)\\s*$`);
const unquote = (name: string): string => name.replaceAll('""', '"');

/**
 * A hand-written one-value INSERT with a `?` placeholder, `INSERT INTO "schema"."table" ("column") VALUES (?)`, as an
 * insert op with `value` in the column: what the conformance bindParameters group sends. Null for any other text.
 */
export function boundInsert(sql: string, value: EditValue): FakeOp | null {
  const match = BOUND_INSERT.exec(sql);
  if (!match) return null;
  const [, schema = '', name = '', column = ''] = match;
  return {
    op: 'insert',
    ref: { schema: unquote(schema), name: unquote(name) },
    values: { [unquote(column)]: value },
    returning: false,
  };
}

const quote = (name: string): string => `"${name.replaceAll('"', '""')}"`;

/** FakeDriver-only statements, for fixtures and tests. */
export const fakeSql = {
  /** Waits `seconds`, or until cancelled. */
  sleep: (seconds: number): string => `SELECT fake_sleep(${seconds})`,
  /** Raises one notice. */
  notice: (message: string): string => `SELECT fake_notice('${message.replaceAll("'", "''")}')`,
  /** Fills a new table with `rows` rows of (`id` integer primary key, `label` text). */
  generate: (ref: FakeRef, rows: number): string =>
    withOp(`CREATE TABLE ${quote(ref.schema)}.${quote(ref.name)} AS SELECT … (${rows} rows)`, {
      op: 'generate',
      ref,
      rows,
    }),
  /** A view showing every row and column of `of`. */
  createView: (ref: FakeRef, of: FakeRef): string =>
    withOp(
      `CREATE VIEW ${quote(ref.schema)}.${quote(ref.name)} AS SELECT * FROM ${quote(of.schema)}.${quote(of.name)}`,
      { op: 'createView', ref, of },
    ),
};
