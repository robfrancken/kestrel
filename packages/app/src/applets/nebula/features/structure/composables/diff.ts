import type {
  ColumnDef,
  ColumnDefinition,
  DataTypeSpec,
  DefaultValue,
  FkAction,
  IndexDef,
  IndexDefinition,
  TableChange,
  TableDefinition,
  TableStructure,
} from '@suite/contracts';

// The editing model's pure core (WP 2.4 item 2): the form state ("draft") built from schema.table, and the exact
// TableChange[] between the two. Every change carries the id of what produced it, so it can be undone alone.

/** A column type as the picker edits it. `raw` is the database's own text, kept until the type is changed. */
export interface TypeDraft {
  base: string;
  length: number | null;
  precision: number | null;
  scale: number | null;
  raw: string | null;
}

export interface ColumnDraft {
  key: string;
  /** The column's name in the database; null for a new column. */
  original: string | null;
  name: string;
  type: TypeDraft;
  nullable: boolean;
  default: DefaultValue;
  autoIncrement: boolean;
  comment: string;
  collation: string;
  primaryKey: boolean;
  dropped: boolean;
  /** Generated columns are read-only in v1. */
  generated: boolean;
}

export interface IndexColumnDraft {
  name: string | null;
  expression: string | null;
  order: 'asc' | 'desc' | null;
}

export interface IndexDraft {
  key: string;
  original: string | null;
  name: string;
  columns: IndexColumnDraft[];
  unique: boolean;
  method: string;
  where: string;
  concurrently: boolean;
  dropped: boolean;
}

export interface ForeignKeyDraft {
  key: string;
  original: string | null;
  name: string;
  columns: string[];
  referencedSchema: string | null;
  referencedTable: string;
  referencedColumns: string[];
  onUpdate: FkAction;
  onDelete: FkAction;
  dropped: boolean;
}

export interface CheckDraft {
  key: string;
  original: string | null;
  name: string;
  expression: string;
  dropped: boolean;
}

export interface UniqueDraft {
  key: string;
  original: string | null;
  name: string;
  columns: string[];
  dropped: boolean;
}

export interface TableDraft {
  columns: ColumnDraft[];
  indexes: IndexDraft[];
  foreignKeys: ForeignKeyDraft[];
  checks: CheckDraft[];
  uniques: UniqueDraft[];
  comment: string;
}

/** One pending change, and the id of the edit that produced it (what "undo" resets). */
export interface StagedChange {
  id: string;
  change: TableChange;
}

let nextKey = 1;
export const newKey = (prefix: string): string => `${prefix}${nextKey++}`;

/** The default as the database reports it, as a DefaultValue. */
export function defaultOf(text: string | null): DefaultValue {
  if (text === null) return { kind: 'none' };
  if (/^null(::[\w\s]+)?$/i.test(text.trim())) return { kind: 'null' };
  return { kind: 'expression', sql: text };
}

export function columnDraft(column: ColumnDef, primaryKey: string[] | null): ColumnDraft {
  return {
    key: newKey('c'),
    original: column.name,
    name: column.name,
    type: {
      base: column.baseType,
      length: column.length,
      precision: column.precision,
      scale: column.scale,
      raw: column.dataType,
    },
    nullable: column.nullable,
    default: defaultOf(column.default),
    autoIncrement: column.autoIncrement,
    comment: column.comment ?? '',
    collation: column.collation ?? '',
    primaryKey: primaryKey?.includes(column.name) ?? column.isPrimaryKey,
    dropped: false,
    generated: column.generated !== null,
  };
}

function indexDraft(index: IndexDef): IndexDraft {
  return {
    key: newKey('i'),
    original: index.name,
    name: index.name,
    columns: index.columns.map((c) => ({ name: c.name, expression: c.expression, order: c.order })),
    unique: index.unique,
    method: index.method ?? '',
    where: index.where ?? '',
    concurrently: false,
    dropped: false,
  };
}

/** The indexes the Indexes section edits: not the primary key's, and not those behind unique constraints. */
export const editableIndexes = (structure: TableStructure): IndexDef[] =>
  structure.indexes.filter((i) => !i.primary && !structure.uniques.some((u) => u.name === i.name));

export function draftOf(structure: TableStructure): TableDraft {
  return {
    columns: structure.columns.map((c) => columnDraft(c, structure.primaryKey)),
    indexes: editableIndexes(structure).map(indexDraft),
    foreignKeys: structure.foreignKeys.map((fk) => ({
      key: newKey('f'),
      original: fk.name,
      name: fk.name,
      columns: [...fk.columns],
      referencedSchema: fk.referencedSchema,
      referencedTable: fk.referencedTable,
      referencedColumns: [...fk.referencedColumns],
      onUpdate: fk.onUpdate,
      onDelete: fk.onDelete,
      dropped: false,
    })),
    checks: structure.checks.map((c) => ({
      key: newKey('k'),
      original: c.name,
      name: c.name,
      expression: c.expression,
      dropped: false,
    })),
    uniques: structure.uniques.map((u) => ({
      key: newKey('u'),
      original: u.name,
      name: u.name,
      columns: [...u.columns],
      dropped: false,
    })),
    comment: structure.comment ?? '',
  };
}

export function emptyColumn(name = ''): ColumnDraft {
  return {
    key: newKey('c'),
    original: null,
    name,
    type: { base: '', length: null, precision: null, scale: null, raw: null },
    nullable: true,
    default: { kind: 'none' },
    autoIncrement: false,
    comment: '',
    collation: '',
    primaryKey: false,
    dropped: false,
    generated: false,
  };
}

const lower = (value: string): string => value.trim().toLowerCase();

/** The spec a type name refers to, by name or alias. */
export function specFor(types: readonly DataTypeSpec[], base: string): DataTypeSpec | undefined {
  const wanted = lower(base);
  return types.find((s) => lower(s.name) === wanted || (s.aliases ?? []).some((a) => lower(a) === wanted));
}

/** The type text to send: the database's own while unchanged, else the picked name with its parameters. */
export function typeText(type: TypeDraft): string {
  if (type.raw !== null) return type.raw;
  const params =
    type.precision !== null
      ? type.scale !== null
        ? `${type.precision},${type.scale}`
        : `${type.precision}`
      : type.length !== null
        ? `${type.length}`
        : '';
  return params ? `${type.base.trim()}(${params})` : type.base.trim();
}

function sameType(a: TypeDraft, b: TypeDraft): boolean {
  if (a.raw !== null && b.raw !== null) return a.raw.trim() === b.raw.trim();
  return (
    lower(a.base) === lower(b.base) &&
    a.length === b.length &&
    a.precision === b.precision &&
    a.scale === b.scale
  );
}

const textOrNull = (value: string): string | null => (value.trim() === '' ? null : value.trim());

export function columnDefinition(column: ColumnDraft): ColumnDefinition {
  return {
    name: column.name.trim(),
    dataType: typeText(column.type),
    nullable: column.nullable,
    default: column.default,
    autoIncrement: column.autoIncrement,
    comment: textOrNull(column.comment),
    collation: textOrNull(column.collation),
  };
}

const sameDefault = (a: DefaultValue, b: DefaultValue): boolean => {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'literal' && b.kind === 'literal')
    return JSON.stringify(a.value) === JSON.stringify(b.value);
  if (a.kind === 'expression' && b.kind === 'expression') return a.sql.trim() === b.sql.trim();
  return true;
};

/** Whether anything besides the name differs (what alterColumn changes). */
export function columnAltered(column: ColumnDraft, base: ColumnDraft): boolean {
  return (
    !sameType(column.type, base.type) ||
    column.nullable !== base.nullable ||
    !sameDefault(column.default, base.default) ||
    column.autoIncrement !== base.autoIncrement ||
    textOrNull(column.comment) !== textOrNull(base.comment) ||
    textOrNull(column.collation) !== textOrNull(base.collation)
  );
}

export function indexDefinition(index: IndexDraft): IndexDefinition {
  return {
    name: textOrNull(index.name),
    columns: index.columns.map((c) => ({
      ...(c.name !== null ? { name: c.name } : { expression: (c.expression ?? '').trim() }),
      ...(c.order ? { order: c.order } : {}),
    })),
    unique: index.unique,
    ...(textOrNull(index.method) ? { method: index.method.trim() } : {}),
    ...(textOrNull(index.where) ? { where: index.where.trim() } : {}),
    ...(index.concurrently ? { concurrently: true } : {}),
  };
}

const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

function fkDefinition(fk: ForeignKeyDraft): Extract<TableChange, { kind: 'addForeignKey' }>['foreignKey'] {
  return {
    name: textOrNull(fk.name),
    columns: [...fk.columns],
    referencedSchema: fk.referencedSchema,
    referencedTable: fk.referencedTable.trim(),
    referencedColumns: [...fk.referencedColumns],
    onUpdate: fk.onUpdate,
    onDelete: fk.onDelete,
  };
}

/**
 * Drops and adds for a list of named things that can't be altered in place: dropped or changed ones are dropped,
 * new or changed ones are added. Both halves of a change share the item's id, so undo restores it whole.
 */
function replaceable<T extends { key: string; original: string | null; dropped: boolean }>(
  prefix: string,
  items: readonly T[],
  bases: readonly T[],
  definition: (item: T) => unknown,
  drop: (name: string) => TableChange,
  add: (item: T) => TableChange,
): { drops: StagedChange[]; adds: StagedChange[] } {
  const drops: StagedChange[] = [];
  const adds: StagedChange[] = [];
  for (const item of items) {
    const id = `${prefix}:${item.key}`;
    const base = bases.find((b) => b.key === item.key);
    if (item.original === null || !base) {
      if (!item.dropped) adds.push({ id, change: add(item) });
      continue;
    }
    if (item.dropped) {
      drops.push({ id, change: drop(item.original) });
      continue;
    }
    if (!sameJson(definition(item), definition(base))) {
      drops.push({ id, change: drop(item.original) });
      adds.push({ id, change: add(item) });
    }
  }
  return { drops, adds };
}

/**
 * The exact changes from `base` (the draft as loaded) to `draft`. Order: constraint and index drops, column drops,
 * renames, alters and adds, the primary key, then constraint and index adds, then the comment, so every statement
 * only refers to columns that exist when it runs. Unchanged drafts produce no changes.
 */
export function diffDraft(
  base: TableDraft,
  draft: TableDraft,
  options: { columnReorder: boolean } = { columnReorder: false },
): StagedChange[] {
  const out: StagedChange[] = [];

  const fks = replaceable(
    'foreignKey',
    draft.foreignKeys,
    base.foreignKeys,
    fkDefinition,
    (name) => ({ kind: 'dropForeignKey', name }),
    (fk) => ({ kind: 'addForeignKey', foreignKey: fkDefinition(fk) }),
  );
  const indexes = replaceable(
    'index',
    draft.indexes,
    base.indexes,
    indexDefinition,
    (name) => ({ kind: 'dropIndex', name }),
    (index) => ({ kind: 'addIndex', index: indexDefinition(index) }),
  );
  const checks = replaceable(
    'check',
    draft.checks,
    base.checks,
    (c) => ({ name: textOrNull(c.name), expression: c.expression.trim() }),
    (name) => ({ kind: 'dropCheck', name }),
    (c) => ({ kind: 'addCheck', name: textOrNull(c.name), expression: c.expression.trim() }),
  );
  const uniques = replaceable(
    'unique',
    draft.uniques,
    base.uniques,
    (u) => ({ name: textOrNull(u.name), columns: u.columns }),
    (name) => ({ kind: 'dropUnique', name }),
    (u) => ({ kind: 'addUnique', name: textOrNull(u.name), columns: [...u.columns] }),
  );
  out.push(...fks.drops, ...indexes.drops, ...checks.drops, ...uniques.drops);

  // Columns.
  const live = draft.columns.filter((c) => !c.dropped);
  for (const column of draft.columns) {
    const base_ = base.columns.find((b) => b.key === column.key);
    if (column.original === null || !base_) continue;
    if (column.dropped)
      out.push({ id: `column:${column.key}:drop`, change: { kind: 'dropColumn', name: column.original } });
  }
  for (const column of draft.columns) {
    const base_ = base.columns.find((b) => b.key === column.key);
    if (column.original === null || !base_ || column.dropped || column.generated) continue;
    const name = column.name.trim();
    if (name !== column.original)
      out.push({
        id: `column:${column.key}:rename`,
        change: { kind: 'renameColumn', name: column.original, newName: name },
      });
    if (columnAltered(column, base_))
      out.push({
        id: `column:${column.key}:alter`,
        change: { kind: 'alterColumn', name, column: columnDefinition(column) },
      });
  }
  live.forEach((column, index) => {
    if (column.original !== null) return;
    const previous = live[index - 1];
    const atEnd = live.slice(index + 1).every((c) => c.original === null);
    const change: TableChange = { kind: 'addColumn', column: columnDefinition(column) };
    if (options.columnReorder && !atEnd) change.after = previous ? previous.name.trim() : null;
    out.push({ id: `column:${column.key}:add`, change });
  });

  // The primary key, compared by column identity (a renamed key column is still the key).
  const keyOf = (columns: readonly ColumnDraft[]): string[] =>
    columns.filter((c) => c.primaryKey && !c.dropped).map((c) => c.key);
  const droppedKeys = new Set(draft.columns.filter((c) => c.dropped).map((c) => c.key));
  const before = keyOf(base.columns).filter((k) => !droppedKeys.has(k));
  const after = keyOf(draft.columns);
  if (!sameJson([...before].sort(), [...after].sort())) {
    const names = after.map((k) => draft.columns.find((c) => c.key === k)?.name.trim() ?? '');
    out.push({
      id: 'primaryKey',
      change: { kind: 'setPrimaryKey', columns: names.length > 0 ? names : null },
    });
  }

  out.push(...uniques.adds, ...checks.adds, ...indexes.adds, ...fks.adds);

  if (textOrNull(draft.comment) !== textOrNull(base.comment))
    out.push({ id: 'comment', change: { kind: 'setComment', comment: textOrNull(draft.comment) } });
  return out;
}

/** The create-mode draft as the TableDefinition of a createTable operation (WP 2.4 item 4). */
export function tableDefinition(
  draft: TableDraft,
  table: { database: string | null; schema: string | null; name: string; options: Record<string, string> },
): TableDefinition {
  const columns = draft.columns.filter((c) => !c.dropped);
  const primaryKey = columns.filter((c) => c.primaryKey).map((c) => c.name.trim());
  return {
    database: table.database,
    schema: table.schema,
    name: table.name.trim(),
    columns: columns.map(columnDefinition),
    primaryKey: primaryKey.length > 0 ? primaryKey : null,
    indexes: draft.indexes.filter((i) => !i.dropped).map(indexDefinition),
    foreignKeys: draft.foreignKeys.filter((fk) => !fk.dropped).map(fkDefinition),
    checks: draft.checks
      .filter((c) => !c.dropped)
      .map((c) => ({ name: textOrNull(c.name), expression: c.expression.trim() })),
    uniques: draft.uniques
      .filter((u) => !u.dropped)
      .map((u) => ({ name: textOrNull(u.name), columns: [...u.columns] })),
    comment: textOrNull(draft.comment),
    options: Object.fromEntries(
      Object.entries(table.options).flatMap(([key, value]) => (value.trim() ? [[key, value.trim()]] : [])),
    ),
  };
}
