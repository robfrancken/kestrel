import type {
  CompletionSchema,
  DataTypeSpec,
  ObjectKind,
  ObjectRef,
  SchemaInfo,
  SchemaNode,
  TableStructure,
} from '@suite/contracts';
import type { Introspector } from '@suite/driver-api';

import { ddlOf } from './introspect/ddl';
import { builtinFunctions } from './introspect/functions';
import { databaseInfo } from './introspect/info';
import { listObjects, storedObject } from './introspect/objects';
import { int, text, type Run } from './introspect/run';
import { tableStructure } from './introspect/table';

// Introspection for one session (spec 02 §7.4, WP 1.3 item 7). Every query runs in the session's worker.

const COMPLETION_SQL = `SELECT m.name AS tbl, m.type, c.name AS col, c.type AS col_type
FROM sqlite_schema m JOIN pragma_table_xinfo(m.name) c
WHERE m.type IN ('table', 'view') AND m.name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND c.hidden <> 1
ORDER BY m.name, c.cid`;

export class SqliteIntrospector implements Introspector {
  constructor(
    private readonly run: Run,
    private readonly file: string,
    private readonly version: string,
  ) {}

  databases(): Promise<string[]> {
    return Promise.resolve(['main']);
  }

  schemas(): Promise<SchemaInfo[]> {
    return Promise.resolve([]);
  }

  objects(
    _scope: { database: string | null; schema: string | null },
    kinds?: ObjectKind[],
  ): Promise<SchemaNode[]> {
    return listObjects(this.run, kinds);
  }

  async table(ref: ObjectRef): Promise<TableStructure> {
    return tableStructure(this.run, ref, await databaseInfo(this.run, this.file, this.version));
  }

  ddl(ref: ObjectRef): Promise<string> {
    return ddlOf(this.run, ref);
  }

  async completion(): Promise<CompletionSchema> {
    const tables = new Map<string, CompletionSchema['tables'][number]>();
    for (const row of await this.run(COMPLETION_SQL)) {
      const name = text(row['tbl']);
      let table = tables.get(name);
      if (!table) {
        table = { schema: null, name, kind: text(row['type']) === 'view' ? 'view' : 'table', columns: [] };
        tables.set(name, table);
      }
      table.columns?.push({ name: text(row['col']), dataType: text(row['col_type']) });
    }
    return {
      defaultSchema: null,
      schemas: [],
      tables: [...tables.values()],
      functions: (await builtinFunctions(this.run)).map((name) => ({ schema: null, name, signature: null })),
      truncated: false,
    };
  }

  types(): Promise<DataTypeSpec[]> {
    return Promise.resolve([]);
  }

  /** From sqlite_stat1 after ANALYZE; otherwise the largest rowid, which is cheap and close for most tables. */
  async estimateCount(ref: ObjectRef): Promise<number | null> {
    const stored = await storedObject(this.run, ref.name);
    if (stored?.type !== 'table') return null;
    const stat = await this.run(
      'SELECT stat FROM sqlite_stat1 WHERE tbl = ? ORDER BY idx IS NOT NULL LIMIT 1',
      [ref.name],
    ).catch(() => []);
    const fromStat = stat[0] ? Number(text(stat[0]['stat']).split(' ')[0]) : Number.NaN;
    if (Number.isFinite(fromStat)) return fromStat;
    const [shape] = await this.run('SELECT wr FROM pragma_table_list(?)', [ref.name]);
    if (int(shape?.['wr']) === 1) return null;
    const [max] = await this.run(`SELECT max(rowid) AS n FROM "${ref.name.replaceAll('"', '""')}"`);
    return int(max?.['n']);
  }
}
