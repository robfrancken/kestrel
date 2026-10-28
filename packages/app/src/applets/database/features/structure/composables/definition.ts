import type { EngineId, ObjectKind, ObjectRef } from '@suite/contracts';
import { quoteIdentifier } from '@suite/sql-tools';

import { dialectOf } from '#app/shared/dialect';

// "Edit definition" (WP 2.4 item 6): the definition from schema.ddl, rearranged so that running it replaces the
// object. Only the statement's head changes (OR REPLACE, or SQL Server's OR ALTER), or a DROP … IF EXISTS goes before
// it; the definition itself is kept as the database reported it. This is the only SQL text the feature puts together
// itself.

const EDITABLE: ReadonlySet<ObjectKind> = new Set([
  'view',
  'materializedView',
  'function',
  'procedure',
  'trigger',
]);

export const editableDefinition = (kind: ObjectKind): boolean => EDITABLE.has(kind);

const WORDS: Partial<Record<ObjectKind, string>> = {
  view: 'VIEW',
  materializedView: 'MATERIALIZED VIEW',
  function: 'FUNCTION',
  procedure: 'PROCEDURE',
  trigger: 'TRIGGER',
};

/** Leading whitespace and comments, then CREATE, with or without OR REPLACE or OR ALTER. */
const HEAD = /^((?:\s|--[^\n]*\n|\/\*[\s\S]*?\*\/)*)(create)(\s+or\s+(?:replace|alter))?(?=\s)/i;

/** `sql` with OR REPLACE (or `words`) after its CREATE, unless it has one. */
function orReplace(sql: string, words = 'OR REPLACE'): string {
  const match = HEAD.exec(sql);
  if (!match || match[3]) return sql;
  const head = `${match[1] ?? ''}${match[2] ?? ''}`;
  return `${head} ${words}${sql.slice(head.length)}`;
}

/** Engines that write definitions as Postgres does, in schemas (WP 5.6: CockroachDB's and Amazon Redshift's too). */
const POSTGRES_SYNTAX: ReadonlySet<EngineId> = new Set(['postgres', 'cockroachdb', 'redshift']);

function qualified(ref: ObjectRef, engine: EngineId): string {
  const dialect = dialectOf(engine);
  const container = POSTGRES_SYNTAX.has(engine) ? ref.schema : ref.database;
  return [container, ref.name]
    .filter((part): part is string => part !== null && part !== '')
    .map((part) => quoteIdentifier(part, dialect))
    .join('.');
}

export function rewriteDefinition(sql: string, ref: ObjectRef, engine: EngineId): string {
  const word = WORDS[ref.kind];
  if (!word) return sql;
  if (POSTGRES_SYNTAX.has(engine)) {
    // Materialized views and triggers have no CREATE OR REPLACE everywhere; they open as reported.
    return ref.kind === 'view' || ref.kind === 'function' || ref.kind === 'procedure' ? orReplace(sql) : sql;
  }
  if (engine === 'mysql' || engine === 'mariadb') {
    if (ref.kind === 'view') return orReplace(sql);
    // Routines and triggers have bodies with semicolons: drop, then recreate inside a DELIMITER block.
    const body = sql.trim().replace(/;\s*$/, '');
    return `DROP ${word} IF EXISTS ${qualified(ref, engine)};\n\nDELIMITER $$\n${body}$$\nDELIMITER ;\n`;
  }
  if (engine === 'sqlite') return `DROP ${word} IF EXISTS ${qualified(ref, engine)};\n${sql}`;
  // WP 5.3 plan §2.16: views, routines and triggers alike, keeping their permissions.
  if (engine === 'sqlserver') return orReplace(sql, 'OR ALTER');
  return sql;
}
