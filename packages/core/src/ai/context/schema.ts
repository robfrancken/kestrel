import type { TableStructure } from '@suite/contracts';
import { tokenize, unquoteIdentifier, type SqlDialect } from '@suite/sql-tools';

// The schema part of an AI context (WP 5.16 plan §3.3.2), from the core's cached introspection of the request's
// database and schema. Tables come in three groups: the ones the SQL or the plan names, then (for Ask) the ones whose
// name or a column's name shares a word with the prompt, both in full; then every other table by name only. "In
// full" is the table's comment, and for each column its name, type, nullability, comment and enum values, plus the
// primary key and foreign keys. Never routine bodies, view definitions, triggers, defaults, checks, indexes,
// statistics, row counts or DDL text.

export interface TableView {
  name: string;
  comment?: string;
  columns: {
    name: string;
    type: string;
    nullable: boolean;
    comment?: string;
    enumValues?: string[];
  }[];
  primaryKey?: string[];
  foreignKeys?: {
    columns: string[];
    references: { schema: string | null; table: string; columns: string[] };
  }[];
}

export interface SchemaGroups {
  /** The SQL's and the plan's tables, in full. */
  named: TableView[];
  /** Ask: tables that share a word with the prompt, in full. */
  related: TableView[];
  /** Every other table, by name only. */
  others: string[];
}

const fold = (name: string): string => name.toLowerCase();

/** Every name the SQL writes, unquoted and folded: identifiers, quoted ones, and keywords a table may be named. */
export function namesIn(sql: string, dialect: SqlDialect): Set<string> {
  const names = new Set<string>();
  for (const token of tokenize(sql, dialect))
    if (token.type === 'identifier' || token.type === 'keyword') names.add(fold(token.text));
    else if (token.type === 'quotedIdentifier') names.add(fold(unquoteIdentifier(token.text)));
  return names;
}

/** The words of a name or a prompt: split on `_`, other non-letters and case changes, folded, three letters or more. */
export function wordsOf(text: string): Set<string> {
  return new Set(
    text
      .replace(/(\p{Ll}|\p{N})(\p{Lu})/gu, '$1 $2')
      .split(/[^\p{L}\p{N}]+|_/u)
      .map(fold)
      .filter((word) => [...word].length >= 3),
  );
}

const view = (table: TableStructure): TableView => ({
  name: table.ref.name,
  ...(table.comment ? { comment: table.comment } : {}),
  columns: table.columns.map((column) => ({
    name: column.name,
    type: column.dataType,
    nullable: column.nullable,
    ...(column.comment ? { comment: column.comment } : {}),
    ...(column.enumValues && column.enumValues.length > 0 ? { enumValues: column.enumValues } : {}),
  })),
  ...(table.primaryKey && table.primaryKey.length > 0 ? { primaryKey: table.primaryKey } : {}),
  ...(table.foreignKeys.length > 0
    ? {
        foreignKeys: table.foreignKeys.map((fk) => ({
          columns: fk.columns,
          references: {
            schema: fk.referencedSchema,
            table: fk.referencedTable,
            columns: fk.referencedColumns,
          },
        })),
      }
    : {}),
});

/** The tables in their groups, each in the schema's order. `named` holds folded names; `prompt` is Ask's, or null. */
export function groupTables(
  tables: readonly TableStructure[],
  named: ReadonlySet<string>,
  prompt: string | null,
): SchemaGroups {
  const asked = prompt === null ? new Set<string>() : wordsOf(prompt);
  const shares = (table: TableStructure): boolean =>
    [table.ref.name, ...table.columns.map((column) => column.name)].some((name) =>
      [...wordsOf(name)].some((word) => asked.has(word)),
    );
  const groups: SchemaGroups = { named: [], related: [], others: [] };
  for (const table of tables)
    if (named.has(fold(table.ref.name))) groups.named.push(view(table));
    else if (asked.size > 0 && shares(table)) groups.related.push(view(table));
    else groups.others.push(table.ref.name);
  return groups;
}
