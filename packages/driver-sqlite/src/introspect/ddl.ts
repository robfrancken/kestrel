import { suiteError, type ObjectRef } from '@suite/contracts';

import { storedObject } from './objects';
import { text, type Run } from './run';

// DDL (WP 1.3 item 7): the stored SQL, and for a table its indexes and triggers too. Every statement ends in `;` on
// its own line, so the script splits cleanly.

const statement = (sql: string): string => `${sql.trim().replace(/;$/, '')};\n`;

export async function ddlOf(run: Run, ref: ObjectRef): Promise<string> {
  const stored = await storedObject(run, ref.name);
  if (!stored || stored.sql === '') throw suiteError('NOT_FOUND', `No object named ${ref.name}`);
  if (stored.type !== 'table') return statement(stored.sql);
  const dependents = await run(
    "SELECT sql FROM sqlite_schema WHERE tbl_name = ? AND type IN ('index', 'trigger') AND sql IS NOT NULL " +
      "ORDER BY type = 'trigger', name",
    [ref.name],
  );
  return [stored.sql, ...dependents.map((row) => text(row['sql']))].map(statement).join('\n');
}
