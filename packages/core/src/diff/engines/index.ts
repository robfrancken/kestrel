import type { CheckDef, ColumnDef, EngineId, TableStructure } from '@suite/contracts';

import type { Scope } from '../model';
import { genericRules } from './generic';
import { mysqlRules } from './mysql';
import { postgresRules } from './postgres';
import { sqliteRules } from './sqlite';

// Engine rules (WP 5.12 §2.3): what each engine's catalog reports differently for the same definition, and how its
// DDL behaves. MySQL and MariaDB are one family; any other engine compares by exact text.

export type Family = 'postgres' | 'mysql' | 'sqlite' | 'generic';

export interface EngineRules {
  family: Family;
  /** The name DDL qualifies objects with: the schema (Postgres), the database (MySQL), or none. */
  qualifier(scope: Scope): string | null;
  /** A column's type as compared. */
  typeOf(column: ColumnDef, table: TableStructure): string;
  /** A check the engine adds by itself for a column type (MariaDB's JSON), which the comparison leaves out. */
  impliedCheck(check: CheckDef, table: TableStructure): boolean;
  /** Compared when not ignored, never scripted. */
  ownerOf(table: TableStructure): string | null;
  tablespaceOf(table: TableStructure): string | null;
  /** The DDL without its owner clause (MySQL's DEFINER=…), for `ignoreOwner`. */
  stripOwner(ddl: string): string;
  /**
   * Foreign keys go inside CREATE TABLE and the table's one ALTER (SQLite, whose ALTER rebuilds the table), never in
   * statements of their own.
   */
  inlineForeignKeys: boolean;
  /** Views pin the tables they read: a column type change or drop under one is refused (Postgres). */
  viewsPinTables: boolean;
  /** CREATE TABLE options from the source table's Info facts; `sameEngine` when both sides are the same engine. */
  tableOptions(table: TableStructure, sameEngine: boolean): Record<string, string>;
}

export function familyOf(engine: EngineId): Family {
  if (engine === 'postgres') return 'postgres';
  if (engine === 'mysql' || engine === 'mariadb') return 'mysql';
  if (engine === 'sqlite') return 'sqlite';
  return 'generic';
}

const RULES: Record<Family, EngineRules> = {
  postgres: postgresRules,
  mysql: mysqlRules,
  sqlite: sqliteRules,
  generic: genericRules,
};

export const rulesFor = (engine: EngineId): EngineRules => RULES[familyOf(engine)];

/** Whether two engines compare: one family, and the same engine outside the known families. */
export const sameFamily = (a: EngineId, b: EngineId): boolean =>
  familyOf(a) === familyOf(b) && (familyOf(a) !== 'generic' || a === b);
