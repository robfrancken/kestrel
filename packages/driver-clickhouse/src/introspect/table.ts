import type { CheckDef, ColumnDef, IndexDef, TableStructure } from '@suite/contracts';
import { tokenize, type Token } from '@suite/sql-tools';

import { bytesText } from '../progress';
import { unquote } from '../state';
import { baseOf, isNullable, parseType } from '../type-name';
import { count, kindOfEngine, text, type Row } from './run';

// One table's structure from its system.tables row, its system.columns rows and its system.data_skipping_indices rows
// (plan §2.14). Pure. The primary key orders and indexes the data, but isn't unique: the Info tab says so. Data-skipping
// indexes are the indexes; `CONSTRAINT … CHECK` comes from the table's CREATE statement; ClickHouse has no foreign
// keys, unique constraints or triggers.

const NOT_UNIQUE = 'not unique; it orders and indexes the data';

const significant = (sql: string): Token[] =>
  tokenize(sql, 'clickhouse').filter((t) => t.type !== 'whitespace' && t.type !== 'comment');

/** `a, (b, c), f(d)` split at its top-level commas, each part trimmed. */
export function splitTopLevel(sql: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (const token of tokenize(sql, 'clickhouse')) {
    if (token.text === '(' || token.text === '[') depth++;
    else if (token.text === ')' || token.text === ']') depth--;
    else if (token.text === ',' && depth === 0) {
      parts.push(sql.slice(start, token.start).trim());
      start = token.end;
    }
  }
  parts.push(sql.slice(start).trim());
  return parts.filter((part) => part !== '');
}

/** A plain column name, unquoted, or null for an expression. */
function nameOf(part: string): string | null {
  const tokens = significant(part);
  const [only] = tokens;
  if (tokens.length !== 1 || only === undefined) return null;
  return only.type === 'identifier' || only.type === 'quotedIdentifier' || only.type === 'keyword'
    ? unquote(only.text)
    : null;
}

/** Strips one pair of parentheses around the whole of `sql`. */
function unwrapped(sql: string): string {
  const tokens = tokenize(sql.trim(), 'clickhouse');
  if (tokens[0]?.text !== '(' || tokens.at(-1)?.text !== ')') return sql.trim();
  let depth = 0;
  for (const [i, token] of tokens.entries()) {
    if (token.text === '(') depth++;
    if (token.text === ')') depth--;
    if (depth === 0 && i < tokens.length - 1) return sql.trim();
  }
  return sql.trim().slice(1, -1).trim();
}

/** `CONSTRAINT name CHECK expr` items of the column list in a CREATE statement. */
export function checksOf(createSql: string): CheckDef[] {
  const tokens = significant(createSql);
  const checks: CheckDef[] = [];
  let depth = 0;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token === undefined) continue;
    if (token.text === '(') depth++;
    if (token.text === ')') depth--;
    const name = tokens[i + 1];
    if (depth !== 1 || token.text.toUpperCase() !== 'CONSTRAINT' || name === undefined) continue;
    if (tokens[i + 2]?.text.toUpperCase() !== 'CHECK') continue;
    let end = i + 3;
    let inner = 0;
    while (end < tokens.length) {
      const text = tokens[end]?.text;
      if (inner === 0 && (text === ',' || text === ')')) break;
      if (text === '(') inner++;
      if (text === ')') inner--;
      end++;
    }
    const first = tokens[i + 3];
    const last = tokens[end - 1];
    if (first !== undefined && last !== undefined)
      checks.push({ name: unquote(name.text), expression: createSql.slice(first.start, last.end) });
    i = end - 1;
  }
  return checks;
}

const ARGS = /\(([^()]*)\)/;

function columnOf(row: Row): ColumnDef {
  const dataType = text(row.type);
  const type = parseType(dataType);
  const base = /^(?:(?:Nullable|LowCardinality)\()*([A-Za-z0-9_]+)/.exec(dataType)?.[1] ?? dataType;
  const args = (ARGS.exec(dataType.slice(dataType.indexOf(base)))?.[1] ?? '').split(',').map((a) => a.trim());
  const numberAt = (i: number) => (args[i] !== undefined && /^\d+$/.test(args[i]) ? Number(args[i]) : null);
  const kind = text(row.default_kind);
  const expression = text(row.default_expression);
  const decimal = baseOf(type).kind === 'decimal';
  const fixedScale = /^Decimal(32|64|128|256)$/.exec(base);
  const enumValues =
    baseOf(type).kind === 'enum'
      ? [...dataType.matchAll(/'((?:[^'\\]|\\.|'')*)'\s*=/g)].map((m) => unquote(`'${m[1] ?? ''}'`))
      : null;
  return {
    name: text(row.name),
    ordinal: count(row.position) ?? 0,
    dataType,
    baseType: base,
    length: base === 'FixedString' ? numberAt(0) : null,
    precision: decimal
      ? fixedScale
        ? { 32: 9, 64: 18, 128: 38, 256: 76 }[fixedScale[1] as '32']
        : numberAt(0)
      : base === 'DateTime64'
        ? numberAt(0)
        : null,
    scale: decimal ? numberAt(fixedScale ? 0 : 1) : null,
    nullable: isNullable(type),
    default: kind === 'DEFAULT' ? expression : null,
    autoIncrement: false,
    identity: null,
    generated:
      kind === 'MATERIALIZED' || kind === 'ALIAS' ? { expression, stored: kind === 'MATERIALIZED' } : null,
    comment: text(row.comment) === '' ? null : text(row.comment),
    collation: null,
    enumValues,
    isPrimaryKey: count(row.is_in_primary_key) === 1,
    foreignKey: null,
  };
}

function indexOf(row: Row): IndexDef {
  const parts = splitTopLevel(unwrapped(text(row.expr)));
  const names = parts.map(nameOf);
  const columns = names.every((name) => name !== null)
    ? names.map((name) => ({ name, expression: null, order: null }))
    : [{ name: null, expression: text(row.expr), order: null }];
  return {
    name: text(row.name),
    columns,
    unique: false,
    primary: false,
    method: text(row.type),
    where: null,
  };
}

/** The TTL clause of `engine_full`, if any. */
const ttlOf = (engineFull: string): string | null =>
  / TTL (.+?)(?: SETTINGS |$)/.exec(engineFull)?.[1]?.trim() ?? null;

function infoOf(table: Row, ephemeral: string[], indexes: Row[]): Record<string, string> {
  const info: Record<string, string> = { Engine: text(table.engine) };
  const add = (key: string, value: string | null) => {
    if (value !== null && value !== '') info[key] = value;
  };
  const primary = text(table.primary_key);
  add('Primary key', primary === '' ? null : `${primary} (${NOT_UNIQUE})`);
  add('Sorting key', text(table.sorting_key));
  add('Partition key', text(table.partition_key));
  add('Sampling key', text(table.sampling_key));
  add('TTL', ttlOf(text(table.engine_full)));
  const rows = count(table.total_rows);
  const bytes = count(table.total_bytes);
  add('Rows', rows === null ? null : String(rows));
  add('Size', bytes === null ? null : bytesText(bytes));
  add('Modified', text(table.metadata_modification_time));
  for (const index of indexes)
    add(`Index ${text(index.name)}`, `${text(index.type)}, granularity ${text(index.granularity)}`);
  add('Ephemeral columns', ephemeral.join(', '));
  return info;
}

export function structureOf(
  database: string,
  table: Row,
  columnRows: Row[],
  indexRows: Row[],
): TableStructure {
  const engine = text(table.engine);
  const kind = kindOfEngine(engine);
  const columns = columnRows.map(columnOf);
  const ephemeral = columnRows
    .filter((row) => text(row.default_kind) === 'EPHEMERAL')
    .map((row) => text(row.name));
  const primary = splitTopLevel(text(table.primary_key)).map((part) => nameOf(part) ?? part);
  const definition = text(table.as_select);
  return {
    ref: { connectionId: '', database, schema: null, name: text(table.name), kind },
    columns,
    primaryKey: primary.length === 0 ? null : primary,
    indexes: indexRows.map(indexOf),
    foreignKeys: [],
    referencedBy: [],
    checks: checksOf(text(table.create_table_query)),
    uniques: [],
    triggers: [],
    comment: text(table.comment) === '' ? null : text(table.comment),
    info: infoOf(table, ephemeral, indexRows),
    definition: kind === 'table' || definition === '' ? null : definition,
  };
}
