import type { ObjectRef } from '@suite/contracts';
import type { Dialect } from '@suite/driver-api';

import { genericRules } from './generic';
import type { EngineRules } from './index';

// Postgres (WP 5.12 §2.3, §2.4): qualified by schema, owner and tablespace in the Info facts, and views pin the
// tables they read. Enum changes are the one piece of SQL the core writes itself, every name through the dialect's
// quoting and every label through literal().

export const postgresRules: EngineRules = {
  ...genericRules,
  family: 'postgres',
  qualifier: (scope) => scope.schema,
  ownerOf: (table) => table.info['owner'] ?? null,
  tablespaceOf: (table) => table.info['tablespace'] ?? null,
  viewsPinTables: true,
};

/** A column of an enum's type, and its default as the catalog writes it. */
export interface EnumUse {
  table: ObjectRef;
  column: string;
  default: string | null;
}

export interface EnumChange {
  ref: ObjectRef;
  /** The target's labels now. */
  from: string[];
  /** The source's labels: what the target gets. */
  to: string[];
}

/** Whether `from` keeps its order inside `to`: then the change only adds labels. */
function onlyAdds(from: string[], to: string[]): boolean {
  let at = 0;
  for (const label of to) if (label === from[at]) at++;
  return at === from.length;
}

/**
 * The statements that turn the target enum into the source's. Added labels only: `ALTER TYPE … ADD VALUE`, each
 * placed after its predecessor. Anything else swaps the type: rename the old one, create the new one, retype each
 * column that uses it (its default dropped and restored around it), drop the old one.
 */
export function enumScript(
  change: EnumChange,
  dialect: Dialect,
  uses: EnumUse[],
): { statements: string[]; warnings: string[]; dataLoss: boolean } {
  const { from, to } = change;
  const type = dialect.qualify(change.ref);
  const label = (value: string) => dialect.literal(value);
  if (onlyAdds(from, to)) {
    const statements: string[] = [];
    to.forEach((value, i) => {
      if (from.includes(value)) return;
      const before = to.slice(0, i).at(-1);
      const after = to.slice(i + 1).find((next) => from.includes(next));
      const place =
        before !== undefined
          ? ` AFTER ${label(before)}`
          : after !== undefined
            ? ` BEFORE ${label(after)}`
            : '';
      statements.push(`ALTER TYPE ${type} ADD VALUE ${label(value)}${place}`);
    });
    return {
      statements,
      warnings: ['A value added to an enum can be used only once the script has committed.'],
      dataLoss: false,
    };
  }
  const oldName = `${change.ref.name}_old`;
  const old = dialect.qualify({ ...change.ref, name: oldName });
  const statements = [
    `ALTER TYPE ${type} RENAME TO ${dialect.quoteIdentifier(oldName)}`,
    `CREATE TYPE ${type} AS ENUM (${to.map(label).join(', ')})`,
  ];
  for (const use of uses) {
    const alter = `ALTER TABLE ${dialect.qualify(use.table)} ALTER COLUMN ${dialect.quoteIdentifier(use.column)}`;
    if (use.default !== null) statements.push(`${alter} DROP DEFAULT`);
    const column = dialect.quoteIdentifier(use.column);
    statements.push(`${alter} TYPE ${type} USING ${column}::text::${type}`);
    if (use.default !== null) statements.push(`${alter} SET DEFAULT ${use.default}`);
  }
  statements.push(`DROP TYPE ${old}`);
  const removed = from.filter((value) => !to.includes(value));
  return {
    statements,
    warnings:
      removed.length === 0
        ? []
        : [
            `Rows whose ${change.ref.name} is ${removed.map((v) => `'${v}'`).join(' or ')} make the change fail.`,
          ],
    dataLoss: removed.length > 0,
  };
}
