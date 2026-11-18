import {
  suiteError,
  SuiteErrorException,
  isSuiteError,
  type CellValue,
  type ColumnMeta,
  type SuiteError,
} from '@suite/contracts';

import type {
  ConnectParams,
  DriverSession,
  ExecuteOptions,
  ExecuteResult,
  Introspector,
  ServerInfo,
} from '../types';
import { evaluateFilter } from './filters';
import { createFakeIntrospector } from './introspector';
import { boundInsert, readOp, type FakeOp } from './ops';
import { literalKind, parameterMismatch, parsePlain } from './plain';
import { applySecurity } from './principals';
import type { FakeServer, FakeSessionHandle } from './server';
import {
  alterTable,
  cloneDatabase,
  columnIndex,
  findTable,
  insertRow,
  matchingRows,
  newDatabase,
  normalizeDefinition,
  rowsOf,
  tableKey,
  updateRow,
  type FakeDatabase,
  type FakeTable,
} from './tables';
import { compareValues, kindOf } from './values';

const cancelled = (): SuiteErrorException =>
  suiteError('CANCELLED', 'canceling statement due to user request', { engineCode: '57014' });

/** One running statement: lets a cancel or a dropped connection interrupt waits and batches. */
class Running {
  private error: SuiteError | null = null;
  private readonly listeners = new Set<(error: SuiteError) => void>();

  interrupt(error: SuiteError): void {
    if (this.error) return;
    this.error = error;
    for (const listener of this.listeners) listener(error);
  }

  check(): void {
    if (this.error) throw new SuiteErrorException(this.error);
  }

  wait(ms: number): Promise<void> {
    this.check();
    return new Promise((resolve, reject) => {
      const done = (error: SuiteError): void => {
        clearTimeout(timer);
        reject(new SuiteErrorException(error));
      };
      const timer = setTimeout(() => {
        this.listeners.delete(done);
        resolve();
      }, ms);
      this.listeners.add(done);
    });
  }
}

interface Output {
  columns: ColumnMeta[] | null;
  rows: CellValue[][];
  result: Omit<ExecuteResult, 'returnedRows'>;
}

const WRITES = new Set<FakeOp['op']>([
  'insert',
  'update',
  'delete',
  'createTable',
  'alterTable',
  'createView',
  'drop',
  'truncate',
  'rename',
  'createSchema',
  'dropSchema',
  'createDatabase',
  'dropDatabase',
  'generate',
  'security',
]);

/** A FakeDriver session: bound to one database (or none, for admin sessions), with Postgres-like transactions. */
export class FakeSession implements DriverSession, FakeSessionHandle {
  readonly server: ServerInfo;
  readonly backendId: string;
  readonly introspector: Introspector;
  readonly database: string | null;
  readonly user: string | null;
  readonly applicationName: string;
  readonly startedAt = new Date().toISOString();
  private schema = 'public';
  private tx: 'idle' | 'active' | 'failed' = 'idle';
  private snapshot: FakeDatabase | null = null;
  private running: Running | null = null;
  private current: { sql: string; startedAt: number } | null = null;
  private alive = true;

  constructor(
    private readonly host: FakeServer,
    private readonly params: ConnectParams,
  ) {
    this.server = { version: host.options.version, versionNumber: 10000, flavor: null };
    this.backendId = host.newBackendId();
    this.database = params.database;
    this.user = params.user;
    this.applicationName = params.applicationName;
    this.introspector = createFakeIntrospector(() => host.database(this.database), host);
    host.register(this);
  }

  async execute(sql: string, opts: ExecuteOptions): Promise<ExecuteResult> {
    if (!this.alive)
      throw suiteError('CONNECTION_LOST', 'connection to server was lost', { retryable: true });
    if (this.running) throw suiteError('INTERNAL', 'FakeDriver: the session is already running a statement');
    const run = new Running();
    this.running = run;
    this.current = { sql, startedAt: Date.now() };
    const onAbort = (): void => run.interrupt(cancelled());
    opts.signal.addEventListener('abort', onAbort);
    try {
      if (opts.signal.aborted) throw cancelled();
      if (this.host.options.latencyMs > 0) await run.wait(this.host.options.latencyMs);
      const injected = this.host.failures.execute?.(sql) ?? null;
      if (injected) throw new SuiteErrorException(injected);
      const output = await this.run(sql, opts, run);
      if (output.columns) {
        opts.onColumns(output.columns);
        const size = Math.max(1, opts.batchSize);
        for (let at = 0; at < output.rows.length; at += size) {
          run.check();
          await opts.onRows(output.rows.slice(at, at + size));
        }
        run.check();
      }
      return { returnedRows: output.columns !== null, ...output.result };
    } catch (error) {
      if (this.tx === 'active') this.tx = 'failed';
      if (error instanceof SuiteErrorException) throw error;
      throw isSuiteError(error)
        ? new SuiteErrorException(error)
        : suiteError('INTERNAL', 'FakeDriver failed');
    } finally {
      opts.signal.removeEventListener('abort', onAbort);
      this.running = null;
      this.current = null;
    }
  }

  statement(): { sql: string; startedAt: number } | null {
    return this.current && { ...this.current };
  }

  transactionState(): 'idle' | 'active' | 'failed' | 'unknown' {
    return this.tx;
  }

  currentDatabase(): Promise<string | null> {
    return Promise.resolve(this.database);
  }

  currentSchema(): Promise<string | null> {
    return Promise.resolve(this.database === null ? null : this.schema);
  }

  setSchema(name: string): Promise<void> {
    return new Promise((resolve) => {
      if (!this.db().schemas.has(name))
        throw suiteError('QUERY_ERROR', `schema "${name}" does not exist`, { engineCode: '3F000' });
      this.schema = name;
      resolve();
    });
  }

  isAlive(): boolean {
    return this.alive;
  }

  close(): Promise<void> {
    if (this.alive && this.snapshot && this.database !== null)
      this.host.databases.set(this.database, this.snapshot);
    this.snapshot = null;
    this.alive = false;
    this.host.unregister(this.backendId);
    return Promise.resolve();
  }

  /** Called by `fake_cancel` from another session. */
  cancelRunning(error: SuiteError): boolean {
    if (!this.running) return false;
    this.running.interrupt(error);
    return true;
  }

  drop(error: SuiteError): void {
    this.running?.interrupt(error);
    this.alive = false;
    this.snapshot = null;
    this.tx = 'idle';
    this.host.unregister(this.backendId);
  }

  private db(): FakeDatabase {
    return this.host.database(this.database);
  }

  private async run(sql: string, opts: ExecuteOptions, run: Running): Promise<Output> {
    const explain = /^\s*EXPLAIN\s/i.test(sql);
    const trailer = explain ? null : readOp(sql);
    const params = opts.params ?? [];
    // The one bound write the fake reads without a trailer: a single-value INSERT (conformance bindParameters).
    const bound = explain || trailer || params.length !== 1 ? null : boundInsert(sql, params[0] ?? null);
    const op = trailer ?? bound;
    if (op === null) return this.runPlain(sql, opts, run);
    // A trailer statement has no placeholders.
    if (trailer && params.length > 0) throw parameterMismatch(0, params.length);
    if (this.tx === 'failed')
      throw suiteError(
        'QUERY_ERROR',
        'current transaction is aborted, commands ignored until end of transaction block',
        {
          engineCode: '25P02',
        },
      );
    if (this.params.readOnly && WRITES.has(op.op)) {
      throw suiteError(
        'READ_ONLY_VIOLATION',
        `cannot execute ${op.op.toUpperCase()} in a read-only transaction`,
        {
          engineCode: '25006',
        },
      );
    }
    return Promise.resolve(this.runOp(op));
  }

  private async runPlain(sql: string, opts: ExecuteOptions, run: Running): Promise<Output> {
    const statement = parsePlain(sql, opts.params);
    const none = (command: string): Output => ({
      columns: null,
      rows: [],
      result: { rowsAffected: null, command, lastInsertId: null },
    });
    if (this.tx === 'failed' && statement.kind !== 'commit' && statement.kind !== 'rollback')
      throw suiteError(
        'QUERY_ERROR',
        'current transaction is aborted, commands ignored until end of transaction block',
        {
          engineCode: '25P02',
        },
      );
    switch (statement.kind) {
      case 'begin':
        if (this.tx === 'idle') {
          this.snapshot = this.database === null ? null : cloneDatabase(this.db());
          this.tx = 'active';
        }
        return none('BEGIN');
      case 'commit':
      case 'rollback': {
        const undo = statement.kind === 'rollback' || this.tx === 'failed';
        if (undo && this.snapshot && this.database !== null)
          this.host.databases.set(this.database, this.snapshot);
        this.snapshot = null;
        this.tx = 'idle';
        return none(undo ? 'ROLLBACK' : 'COMMIT');
      }
      case 'set':
        return none('SET');
      case 'sleep': {
        const timeout = this.params.statementTimeoutMs;
        if (timeout !== null && timeout < statement.seconds * 1000) {
          await run.wait(timeout);
          throw suiteError('TIMEOUT', 'canceling statement due to statement timeout', {
            engineCode: '57014',
          });
        }
        await run.wait(statement.seconds * 1000);
        return none('SELECT');
      }
      case 'cancel':
      case 'terminate': {
        // As pg_cancel_backend answers: whether a session matched (the id, and the start when one was given).
        const found = this.host.session(statement.backendId);
        const target =
          found && (statement.startedAt === null || found.startedAt === statement.startedAt)
            ? found
            : undefined;
        if (statement.kind === 'cancel') target?.cancelRunning(cancelled());
        else
          target?.drop(
            suiteError('CONNECTION_LOST', 'terminating connection due to administrator command', {
              engineCode: '57P01',
              retryable: true,
            }),
          );
        return {
          columns: [
            {
              name: `fake_${statement.kind}`,
              typeName: 'bool',
              kind: 'boolean',
              nullable: null,
              source: null,
            },
          ],
          rows: [[target !== undefined]],
          result: { rowsAffected: null, command: 'SELECT', lastInsertId: null },
        };
      }
      case 'notice':
        opts.onNotice?.(statement.message);
        return none('SELECT');
      case 'explain':
        return {
          columns: [{ name: 'QUERY PLAN', typeName: 'text', kind: 'text', nullable: null, source: null }],
          rows: [[`Fake plan for: ${statement.sql.split('\n')[0] ?? ''}`]],
          result: { rowsAffected: null, command: 'EXPLAIN', lastInsertId: null },
        };
      case 'literals':
        return {
          columns: statement.columns.map(({ name, value }) => {
            const kind = literalKind(value);
            const typeName = kind === 'number' ? 'numeric' : kind === 'boolean' ? 'bool' : kind;
            return { name, typeName, kind, nullable: null, source: null };
          }),
          rows: [statement.columns.map((c) => c.value)],
          result: { rowsAffected: null, command: 'SELECT', lastInsertId: null },
        };
    }
  }

  private meta(table: FakeTable, names: string[]): ColumnMeta[] {
    const { def } = rowsOf(this.db(), table);
    return names.map((name) => {
      const column = def.columns[columnIndex(def, name)];
      return {
        name,
        typeName: (column?.dataType ?? 'text').replace(/\(.*\)/, ''),
        kind: kindOf(column?.dataType ?? 'text'),
        nullable: column?.nullable ?? null,
        source: { database: this.database, schema: def.schema, table: def.name, column: name },
      };
    });
  }

  private writeResult(
    table: FakeTable,
    rows: CellValue[][],
    returning: boolean,
    command: string,
    id: string | null,
  ): Output {
    return {
      columns: returning
        ? this.meta(
            table,
            table.def.columns.map((c) => c.name),
          )
        : null,
      rows: returning ? rows : [],
      result: { rowsAffected: rows.length, command, lastInsertId: id },
    };
  }

  private runOp(op: FakeOp): Output {
    const ddl = (command: string): Output => ({
      columns: null,
      rows: [],
      result: { rowsAffected: null, command, lastInsertId: null },
    });
    switch (op.op) {
      case 'select': {
        const table = findTable(this.db(), op.ref);
        const { def, rows } = rowsOf(this.db(), table);
        const names = op.columns ?? def.columns.map((c) => c.name);
        const at = names.map((name) => columnIndex(def, name));
        const read = (row: CellValue[]) => (column: string) => row[columnIndex(def, column)] ?? null;
        const order = op.sort.map((s) => ({ i: columnIndex(def, s.column), desc: s.direction === 'desc' }));
        const picked = rows
          .filter((row) => evaluateFilter(op.filters, read(row)))
          .sort((a, b) => {
            for (const { i, desc } of order) {
              const x = a[i] ?? null;
              const y = b[i] ?? null;
              // Postgres puts NULLs last ascending and first descending.
              const c = x === null ? (y === null ? 0 : 1) : y === null ? -1 : (compareValues(x, y) ?? 0);
              if (c !== 0) return desc ? -c : c;
            }
            return 0;
          })
          .slice(op.offset, op.offset + op.limit)
          .map((row) => at.map((i) => row[i] ?? null));
        return {
          columns: this.meta(table, names),
          rows: picked,
          result: { rowsAffected: null, command: 'SELECT', lastInsertId: null },
        };
      }
      case 'count': {
        const table = findTable(this.db(), op.ref);
        const { def, rows } = rowsOf(this.db(), table);
        const read = (row: CellValue[]) => (column: string) => row[columnIndex(def, column)] ?? null;
        const count = rows.filter((row) => evaluateFilter(op.filters, read(row))).length;
        return {
          columns: [{ name: 'count', typeName: 'int8', kind: 'bigint', nullable: false, source: null }],
          rows: [[count]],
          result: { rowsAffected: null, command: 'SELECT', lastInsertId: null },
        };
      }
      case 'insert': {
        const table = this.writable(op.ref);
        const row = insertRow(table, op.values);
        const auto = table.def.columns.findIndex((c) => c.autoIncrement);
        const value = auto >= 0 ? row[auto] : null;
        const id = typeof value === 'number' ? String(value) : null;
        return this.writeResult(table, [row], op.returning, 'INSERT', id);
      }
      case 'update': {
        const table = this.writable(op.ref);
        const rows = matchingRows(table, op.key).map((r) => updateRow(table, r, op.set));
        return this.writeResult(table, rows, op.returning, 'UPDATE', null);
      }
      case 'delete': {
        const table = this.writable(op.ref);
        const hits = new Set(matchingRows(table, op.key));
        const removed = table.rows.filter((_, r) => hits.has(r));
        table.rows = table.rows.filter((_, r) => !hits.has(r));
        return this.writeResult(table, removed, op.returning, 'DELETE', null);
      }
      case 'createTable': {
        const db = this.db();
        const schema = op.table.schema ?? 'public';
        if (!db.schemas.has(schema))
          throw suiteError('QUERY_ERROR', `schema "${schema}" does not exist`, { engineCode: '3F000' });
        const key = tableKey({ schema, name: op.table.name });
        if (db.tables.has(key))
          throw suiteError('QUERY_ERROR', `relation "${op.table.name}" already exists`, {
            engineCode: '42P07',
          });
        const def = normalizeDefinition({ ...op.table, database: this.database, schema });
        db.tables.set(key, { kind: 'table', def, rows: [], nextId: 1, viewOf: null });
        return ddl('CREATE TABLE');
      }
      case 'generate': {
        const db = this.db();
        const def = normalizeDefinition({
          database: this.database,
          schema: op.ref.schema,
          name: op.ref.name,
          columns: [
            {
              name: 'id',
              dataType: 'integer',
              nullable: false,
              default: { kind: 'none' },
              autoIncrement: true,
              comment: null,
              collation: null,
            },
            {
              name: 'label',
              dataType: 'text',
              nullable: true,
              default: { kind: 'none' },
              autoIncrement: false,
              comment: null,
              collation: null,
            },
          ],
          primaryKey: ['id'],
          indexes: [],
          foreignKeys: [],
          checks: [],
          uniques: [],
          comment: null,
          options: {},
        });
        const rows = Array.from({ length: op.rows }, (_, i): CellValue[] => [i + 1, `row ${i + 1}`]);
        db.tables.set(tableKey(op.ref), { kind: 'table', def, rows, nextId: op.rows + 1, viewOf: null });
        return ddl('SELECT');
      }
      case 'createView': {
        const db = this.db();
        const base = findTable(db, op.of);
        db.tables.set(tableKey(op.ref), {
          kind: 'view',
          def: { ...structuredClone(base.def), schema: op.ref.schema, name: op.ref.name },
          rows: [],
          nextId: 1,
          viewOf: op.of,
        });
        return ddl('CREATE VIEW');
      }
      case 'alterTable':
        alterTable(this.writable(op.ref), op.change);
        return ddl(op.change.kind === 'addIndex' ? 'CREATE INDEX' : 'ALTER TABLE');
      case 'drop': {
        const table = findTable(this.db(), op.ref);
        if (table.kind !== op.kind)
          throw suiteError('QUERY_ERROR', `"${op.ref.name}" is not a ${op.kind}`, { engineCode: '42809' });
        this.db().tables.delete(tableKey(op.ref));
        return ddl(op.kind === 'view' ? 'DROP VIEW' : 'DROP TABLE');
      }
      case 'truncate':
        this.writable(op.ref).rows = [];
        return ddl('TRUNCATE TABLE');
      case 'rename': {
        const db = this.db();
        const table = findTable(db, op.ref);
        db.tables.delete(tableKey(op.ref));
        table.def = { ...table.def, name: op.newName };
        db.tables.set(tableKey({ schema: op.ref.schema, name: op.newName }), table);
        return ddl('ALTER TABLE');
      }
      case 'createSchema':
        this.db().schemas.add(op.name);
        return ddl('CREATE SCHEMA');
      case 'dropSchema': {
        const db = this.db();
        db.schemas.delete(op.name);
        for (const [key, table] of db.tables) if (table.def.schema === op.name) db.tables.delete(key);
        return ddl('DROP SCHEMA');
      }
      case 'createDatabase':
        this.outsideTransaction('CREATE DATABASE');
        if (this.host.databases.has(op.name))
          throw suiteError('QUERY_ERROR', `database "${op.name}" already exists`, { engineCode: '42P04' });
        this.host.databases.set(op.name, newDatabase());
        return ddl('CREATE DATABASE');
      case 'dropDatabase':
        this.outsideTransaction('DROP DATABASE');
        if (!this.host.databases.has(op.name))
          throw suiteError('QUERY_ERROR', `database "${op.name}" does not exist`, { engineCode: '3D000' });
        if (op.name === this.database || this.host.inUse(op.name, this.backendId))
          throw suiteError('QUERY_ERROR', `database "${op.name}" is being accessed by other users`, {
            engineCode: '55006',
          });
        this.host.databases.delete(op.name);
        return ddl('DROP DATABASE');
      case 'security':
        if (op.operation) applySecurity(this.host, op.operation);
        return ddl(op.command);
    }
  }

  private writable(ref: { schema: string; name: string }): FakeTable {
    const table = findTable(this.db(), ref);
    if (table.kind !== 'table')
      throw suiteError('QUERY_ERROR', `cannot change view "${ref.name}"`, { engineCode: '55000' });
    return table;
  }

  private outsideTransaction(command: string): void {
    if (this.tx !== 'idle')
      throw suiteError('QUERY_ERROR', `${command} cannot run inside a transaction block`, {
        engineCode: '25001',
      });
  }
}
