import type {
  CompletionSchema,
  DataTypeSpec,
  ObjectKind,
  ObjectRef,
  SchemaInfo,
  SchemaNode,
  TableStructure,
} from '@suite/contracts';
import { reportStatement, type IntrospectOptions, type Introspector } from '@suite/driver-api';

import { ddlOf } from './introspect/ddl';
import { builtinFunctions } from './introspect/functions';
import { databaseInfo } from './introspect/info';
import { LISTED, listObjects, storedObject } from './introspect/objects';
import { int, text, type Run } from './introspect/run';
import { tableStructure, tableStructures } from './introspect/table';

// Introspection for one session (spec 02 §7.4, WP 1.3 item 7). Every query runs in the session's worker and is
// reported to `opts.onStatement` for the console log (SQL-12).

const COMPLETION_SQL = `SELECT m.name AS tbl, m.type, c.name AS col, c.type AS col_type
FROM sqlite_schema m JOIN pragma_table_xinfo(m.name) c
WHERE m.type IN ('table', 'view') AND ${LISTED} AND c.hidden <> 1
ORDER BY m.name, c.cid`;

export class SqliteIntrospector implements Introspector {
  constructor(
    private readonly run: Run,
    /** Null for a database with no file of its own (a libSQL server, WP 5.7). */
    private readonly file: string | null,
    private readonly version: string,
  ) {}

  /** `run`, reporting each query to `opts.onStatement` when there is one. */
  private on(opts?: IntrospectOptions): Run {
    if (!opts?.onStatement) return this.run;
    return (sql, params) =>
      reportStatement(
        opts,
        sql,
        () => this.run(sql, params),
        (rows) => rows.length,
      );
  }

  databases(): Promise<string[]> {
    return Promise.resolve(['main']);
  }

  schemas(): Promise<SchemaInfo[]> {
    return Promise.resolve([]);
  }

  objects(
    _scope: { database: string | null; schema: string | null },
    kinds?: ObjectKind[],
    opts?: IntrospectOptions,
  ): Promise<SchemaNode[]> {
    return listObjects(this.on(opts), kinds);
  }

  async table(ref: ObjectRef, opts?: IntrospectOptions): Promise<TableStructure> {
    const run = this.on(opts);
    return tableStructure(run, ref, await databaseInfo(run, this.file, this.version));
  }

  /** Every table and view objects() lists, as `table()` builds each, in a fixed number of statements (WP 5.12). */
  async tables(
    _scope: { database: string | null; schema: string | null },
    opts?: IntrospectOptions,
  ): Promise<TableStructure[]> {
    const run = this.on(opts);
    return tableStructures(run, await databaseInfo(run, this.file, this.version));
  }

  ddl(ref: ObjectRef, opts?: IntrospectOptions): Promise<string> {
    return ddlOf(this.on(opts), ref);
  }

  async completion(
    _scope?: { database: string | null; schema: string | null },
    opts?: IntrospectOptions,
  ): Promise<CompletionSchema> {
    const run = this.on(opts);
    const tables = new Map<string, CompletionSchema['tables'][number]>();
    for (const row of await run(COMPLETION_SQL)) {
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
      functions: (await builtinFunctions(run)).map((name) => ({ schema: null, name, signature: null })),
      truncated: false,
    };
  }

  types(): Promise<DataTypeSpec[]> {
    return Promise.resolve([]);
  }

  /** From sqlite_stat1 after ANALYZE; otherwise the largest rowid, which is cheap and close for most tables. */
  async estimateCount(ref: ObjectRef, opts?: IntrospectOptions): Promise<number | null> {
    const run = this.on(opts);
    const stored = await storedObject(run, ref.name);
    if (stored?.type !== 'table') return null;
    // Checked first, so the console log doesn't show a failing query on databases never analysed.
    const [hasStat] = await run(`SELECT 1 FROM sqlite_schema WHERE name = 'sqlite_stat1'`);
    const stat = hasStat
      ? await run('SELECT stat FROM sqlite_stat1 WHERE tbl = ? ORDER BY idx IS NOT NULL LIMIT 1', [
          ref.name,
        ]).catch(() => [])
      : [];
    const fromStat = stat[0] ? Number(text(stat[0]['stat']).split(' ')[0]) : Number.NaN;
    if (Number.isFinite(fromStat)) return fromStat;
    const [shape] = await run('SELECT wr FROM pragma_table_list(?)', [ref.name]);
    if (int(shape?.['wr']) === 1) return null;
    const [max] = await run(`SELECT max(rowid) AS n FROM "${ref.name.replaceAll('"', '""')}"`);
    return int(max?.['n']);
  }
}
