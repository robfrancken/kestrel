import { suiteError, type ObjectRef } from '@suite/contracts';
import type { IntrospectOptions } from '@suite/driver-api';
import { tokenize } from '@suite/sql-tools';

import { qualify, quoteIdentifier } from '../dialect/quote';
import { unquote } from '../state';
import { text, type Catalog } from './run';

// An object's DDL (plan §2.14): SHOW CREATE, which masks secrets in engine arguments (`[HIDDEN]`) unless
// `format_display_secrets_in_show_and_select` is on; the driver never sends that setting and refuses it everywhere
// (settings.ts). The statement comes back as the server wrote it, except that the database before the created
// object's own name is left out, so it creates the object in whichever database it runs in.

const CREATED = new Set(['TABLE', 'VIEW', 'DICTIONARY']);
const SKIPPED = new Set([
  'CREATE',
  'OR',
  'REPLACE',
  'TEMPORARY',
  'MATERIALIZED',
  'LIVE',
  'WINDOW',
  'IF',
  'NOT',
  'EXISTS',
]);

/** `CREATE TABLE db.t …` → `CREATE TABLE t …` when `db` is `database`; anything else is returned as it is. */
export function withoutDatabase(statement: string, database: string): string {
  const tokens = tokenize(statement, 'clickhouse').filter(
    (t) => t.type !== 'whitespace' && t.type !== 'comment',
  );
  let at = 0;
  while (at < tokens.length && SKIPPED.has(tokens[at]?.text.toUpperCase() ?? '')) at++;
  if (!CREATED.has(tokens[at]?.text.toUpperCase() ?? '')) return statement;
  at++;
  while (at < tokens.length && SKIPPED.has(tokens[at]?.text.toUpperCase() ?? '')) at++;
  const [db, dot, name] = [tokens[at], tokens[at + 1], tokens[at + 2]];
  if (db === undefined || dot?.text !== '.' || name === undefined || unquote(db.text) !== database)
    return statement;
  return statement.slice(0, db.start) + statement.slice(name.start);
}

const SHOW: Partial<Record<ObjectRef['kind'], string>> = {
  table: 'TABLE',
  materializedView: 'TABLE',
  view: 'VIEW',
};

export async function ddlOf(
  catalog: Catalog,
  ref: ObjectRef,
  database: string,
  opts?: IntrospectOptions,
): Promise<string> {
  if (ref.kind === 'database') {
    const [row] = await catalog(`SHOW CREATE DATABASE ${quoteIdentifier(ref.name)}`, {}, opts);
    return text(row?.statement);
  }
  if (ref.kind === 'function') {
    const [row] = await catalog(
      'SELECT create_query FROM system.functions WHERE name = {name:String}',
      { name: ref.name },
      opts,
    );
    if (row === undefined) throw suiteError('NOT_FOUND', `There is no function ${ref.name}.`);
    return text(row.create_query);
  }
  const show = SHOW[ref.kind];
  if (show === undefined) throw suiteError('UNSUPPORTED', `ClickHouse has no ${ref.kind} DDL here.`);
  const [row] = await catalog(`SHOW CREATE ${show} ${qualify({ database, name: ref.name })}`, {}, opts);
  if (row === undefined) throw suiteError('NOT_FOUND', `There is no ${ref.kind} ${ref.name}.`);
  return withoutDatabase(text(row.statement), database);
}
