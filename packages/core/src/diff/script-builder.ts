import type { ObjectRef, StructureOperation, TableStructure } from '@suite/contracts';
import type { Dialect } from '@suite/driver-api';
import type { SqlDialect } from '@suite/sql-tools';

import type { Ordered } from './order';
import { sourceStatements } from './statements';
import { referencedNames } from './tokens';

// The script as it is built (WP 5.12 §2.4): parts in phases, each the statements of one or more items, and the
// warnings the dialect and the items add on the way.

export interface Part extends Ordered {
  itemIds: string[];
  statements: string[];
  transactional: boolean;
}

/** Where a part runs and what it is for; `name` and `requires` only for the dependency sort. */
export type PartFields = Pick<Part, 'phase' | 'rank' | 'itemIds'> & Partial<Pick<Part, 'name' | 'requires'>>;

const NO_NAMES: ReadonlySet<string> = new Set();

export class ScriptBuilder {
  readonly parts: Part[] = [];
  readonly warnings: string[] = [];
  /** Some statements bring their own transaction control (a SQLite rebuild). */
  ownTransactionControl = false;

  constructor(readonly dialect: Dialect) {}

  get sql(): SqlDialect {
    return this.dialect.sqlToolsDialect;
  }

  push(fields: PartFields & { statements: string[]; transactional?: boolean }): void {
    this.parts.push({
      name: null,
      requires: NO_NAMES,
      transactional: true,
      seq: this.parts.length,
      ...fields,
    });
  }

  /** The dialect's statements for `op`, as one part. */
  async structure(
    fields: PartFields,
    op: StructureOperation,
    current: TableStructure | null = null,
  ): Promise<void> {
    const built = await this.dialect.structure(op, current);
    this.warnings.push(...built.warnings);
    if (!built.transactional) this.ownTransactionControl = true;
    this.push({ ...fields, statements: built.statements, transactional: built.transactional });
  }

  drop(fields: PartFields, ref: ObjectRef): Promise<void> {
    return this.structure(fields, { kind: 'dropObject', ref, cascade: false });
  }

  /**
   * DDL read from a server for `own`, as one part; only a warning when it is anything but one CREATE of that object
   * followed by COMMENT ON or ALTER of it.
   */
  fromServer(fields: PartFields, own: ObjectRef, what: string, ddl: string): void {
    const statements = sourceStatements(ddl, this.sql, own);
    if (statements !== null) this.push({ ...fields, statements });
    else
      this.warnings.push(
        `The definition of ${what} holds more than one CREATE of it and COMMENT or ALTER statements on it, so it isn't scripted.`,
      );
  }

  /** The names a definition mentions, its own left out. */
  names(ddl: string, own: string): ReadonlySet<string> {
    const names = referencedNames(ddl, this.sql);
    names.delete(own);
    return names;
  }
}
