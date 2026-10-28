import { suiteError, type CellValue, type ColumnMeta, type SuiteErrorException } from '@suite/contracts';
import type {
  DriverSession,
  ExecuteOptions,
  ExecuteResult,
  Introspector,
  ServerInfo,
} from '@suite/driver-api';
import { quoteIdentifier } from '@suite/sql-tools';

import { commandOf, prepareBatch } from './batch';
import { planTooLarge, SHOWPLAN_MAX_BYTES, showplanStatements } from './explain/normalize';
import { bindParams } from './bind';
import { sqlserverError } from './errors';
import { SqlserverIntrospector } from './introspector';
import { assertReadOnlyAllowed, transactionControl } from './read-only';
import { Results } from './results';
import { IGNORE, rowsOf, type TdsPort } from './tds-port';

// One SQL Server session (WP 5.3 plan §2.5): one batch per execute, its first result set streamed with backpressure,
// later ones counted, transaction state from the server, cancel as an attention, and the statement timeout as the
// session's own timer over the whole batch: tedious's request timer stops at the first packet, so a batch that sends a
// row and then waits would never time out.

export interface SessionOptions {
  readOnly: boolean;
  statementTimeoutMs: number | null;
  /** Scrubbed from every error. */
  password: string | null;
}

/** Statements whose OUTPUT rows are rows they changed, so the DONE count is still rows affected. */
const ROW_CHANGES = new Set(['INSERT', 'UPDATE', 'DELETE', 'MERGE']);
/** The column SQL Server names each showplan result set's one column. */
const SHOWPLAN_COLUMN = 'Microsoft SQL Server 2005 XML Showplan';
const PLAN_COLUMNS: ColumnMeta[] = [
  { name: 'StatementText', typeName: 'nvarchar(max)', kind: 'text', nullable: false, source: null },
  { name: 'QueryPlan', typeName: 'xml', kind: 'other', nullable: false, source: null },
];

const closed = () => suiteError('CONNECTION_LOST', 'The SQL Server session is closed');
/** The savepoint a read-only batch inside the caller's transaction is rolled back to. */
const READ_ONLY_SAVEPOINT = '__suite_ro';

export class SqlserverSession implements DriverSession {
  readonly introspector: Introspector;
  /** XACT_STATE() was -1 after an error: only a ROLLBACK helps. */
  private failed = false;
  /** A read-only batch's rollback wrap is open: no transaction the caller sees. */
  private wrapped = false;
  private dead = false;
  /** A caller's batch is running: the only request a cancel may stop (never the session's own rollback). */
  private running = false;

  constructor(
    private readonly port: TdsPort,
    readonly server: ServerInfo,
    readonly backendId: string,
    private readonly options: SessionOptions,
  ) {
    this.introspector = new SqlserverIntrospector((sql, params) => this.run(sql, params), server);
  }

  /**
   * A catalog query's rows, keyed by column name, with tedious's values; `?` placeholders bound. Only the introspector
   * holds it: it sends SQL the gate never saw.
   */
  private async run(sql: string, params: readonly CellValue[] = []): Promise<Record<string, unknown>[]> {
    if (!this.isAlive()) throw closed();
    const bound = params.length > 0 ? bindParams(sql, params) : null;
    let names: string[] = [];
    const rows: Record<string, unknown>[] = [];
    const handlers = {
      ...IGNORE,
      columns: (columns: { colName: string }[]) => {
        names = columns.map((column) => column.colName);
      },
      row: (values: unknown[]) => rows.push(Object.fromEntries(names.map((name, i) => [name, values[i]]))),
    };
    try {
      if (bound) await this.port.rpc(bound.sql, bound.params, handlers);
      else await this.port.batch(sql, handlers);
    } catch (error) {
      throw sqlserverError(error, { sql, password: this.options.password });
    }
    return rows;
  }

  /** Sends an attention for the caller's batch that is running, if one is (cancel.ts). */
  cancel(): void {
    if (this.running) this.port.cancel();
  }

  /**
   * A session that can't reset itself (a rollback that failed, a planning setting left on) closes its connection: the
   * server then rolls back its transaction and frees its locks, and the core reconnects.
   */
  private async closeBroken(): Promise<void> {
    this.dead = true;
    await this.port.close().catch(() => undefined);
  }

  async execute(sql: string, options: ExecuteOptions): Promise<ExecuteResult> {
    if (!this.isAlive()) throw closed();
    if (options.signal.aborted) throw suiteError('CANCELLED', 'The batch was cancelled');
    const prepared = prepareBatch(sql);
    if ('noop' in prepared)
      return { returnedRows: false, rowsAffected: null, command: prepared.noop, lastInsertId: null };
    // Plan-only: nothing in the batch runs, so a read-only session lets it through unwrapped.
    if ('explain' in prepared) return this.explain(prepared.explain, options);
    // Read-only: a batch of transaction control runs as it is. Any other is undone after it runs: inside a transaction
    // the session opens and rolls back, or, inside the caller's own, back to a savepoint, so a COMMIT commits nothing.
    if (!this.options.readOnly || assertReadOnlyAllowed(prepared.run) === 'transaction')
      return this.runBatch(prepared.run, options);
    return this.port.inTransaction()
      ? this.inSavepoint(prepared.run, options)
      : this.inRolledBackTransaction(prepared.run, options);
  }

  private async inRolledBackTransaction(sql: string, options: ExecuteOptions): Promise<ExecuteResult> {
    this.wrapped = true;
    try {
      await this.quiet('BEGIN TRANSACTION');
      return await this.runBatch(sql, options);
    } finally {
      // After an error or a cancel too. A session that still holds a transaction may hold the batch's changes.
      const undone = await this.port.batch('IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION', IGNORE).then(
        () => !this.port.inTransaction(),
        () => false,
      );
      this.wrapped = false;
      if (!undone) await this.closeBroken();
    }
  }

  /** Inside the caller's transaction: a savepoint before the batch and a rollback to it after, or of all when doomed. */
  private async inSavepoint(sql: string, options: ExecuteOptions): Promise<ExecuteResult> {
    // A distributed transaction takes no savepoint: the batch doesn't run.
    await this.quiet(`SAVE TRANSACTION ${READ_ONLY_SAVEPOINT}`);
    try {
      return await this.runBatch(sql, options);
    } finally {
      await this.port
        .batch(
          `IF XACT_STATE() = 1 ROLLBACK TRANSACTION ${READ_ONLY_SAVEPOINT} ELSE IF XACT_STATE() = -1 ROLLBACK TRANSACTION`,
          IGNORE,
        )
        .catch(() => this.closeBroken());
    }
  }

  private async runBatch(sql: string, options: ExecuteOptions): Promise<ExecuteResult> {
    const bound = options.params && options.params.length > 0 ? bindParams(sql, options.params) : null;
    const results = new Results(this.port, options, () => this.cancel());
    try {
      await this.request(sql, options.signal, () =>
        bound
          ? this.port.rpc(bound.sql, bound.params, results.handlers)
          : this.port.batch(sql, results.handlers),
      );
      await results.finish();
    } catch (error) {
      throw results.failure ? results.failure.error : error;
    } finally {
      results.close();
    }
    const extra = results.sets - 1;
    if (extra > 0)
      options.onNotice?.(
        `This batch returned ${extra} more result ${extra === 1 ? "set, which isn't" : "sets, which aren't"} shown. ` +
          'Put GO between the queries, or run them one at a time, to see each.',
      );
    const command = commandOf(sql);
    const returnedRows = results.sets > 0;
    return {
      returnedRows,
      rowsAffected: !returnedRows || (command !== null && ROW_CHANGES.has(command)) ? results.counts : null,
      command,
      lastInsertId: null,
    };
  }

  /**
   * The showplan XML of each statement in `batch` (§2.10). Plan-only (`SHOWPLAN_XML`) the server plans the batch and
   * runs nothing; analysed (`STATISTICS XML`) it runs it, and the data result sets are dropped. Each setting is alone
   * in its batch, and is turned off in a `finally`: a session left planning instead of running is closed, so the core
   * reconnects. Past SHOWPLAN_MAX_BYTES the batch is cancelled: those plans would be refused anyway.
   */
  async showplans(batch: string, analyze: boolean, signal: AbortSignal): Promise<string[]> {
    if (!this.isAlive()) throw closed();
    if (analyze) {
      if (this.options.readOnly) assertReadOnlyAllowed(batch);
      // The core runs ANALYZE inside a transaction it rolls back. A batch that ends it keeps the changes made before,
      // and one that turns NOEXEC or SHOWPLAN on stops the rollback running.
      const control = transactionControl(batch);
      if (control.transactions > 0 || control.stopsRunning)
        throw suiteError(
          'INVALID_INPUT',
          "EXPLAIN ANALYZE can't run a statement that ends a transaction or stops the server running statements.",
          {
            hint:
              'Leave out COMMIT, ROLLBACK, SAVE TRANSACTION, BEGIN TRANSACTION, and SET NOEXEC, PARSEONLY, FMTONLY' +
              ' or SHOWPLAN, or use a plan-only EXPLAIN.',
          },
        );
    }
    const transaction = this.port.transactionId();
    const setting = analyze ? 'STATISTICS XML' : 'SHOWPLAN_XML';
    await this.quiet(`SET ${setting} ON`);
    const plans: string[] = [];
    let showplan = false;
    let bytes = 0;
    let failure: { error: unknown } | null = null;
    try {
      await this.request(batch, signal, () =>
        this.port.batch(batch, {
          ...IGNORE,
          columns: (columns) => {
            showplan = columns.length === 1 && columns[0]?.colName === SHOWPLAN_COLUMN;
          },
          row: (values) => {
            const xml = values[0];
            if (!showplan || typeof xml !== 'string' || bytes > SHOWPLAN_MAX_BYTES) return;
            bytes += xml.length * 2;
            if (bytes > SHOWPLAN_MAX_BYTES) this.port.cancel();
            else plans.push(xml);
          },
        }),
      );
    } catch (error) {
      failure = { error };
    } finally {
      await this.port.batch(`SET ${setting} OFF`, IGNORE).catch(() => this.closeBroken());
    }
    // EXEC('COMMIT') passes the check above, and so does any statement the classifier misses.
    if (analyze && transaction !== null && this.port.transactionId() !== transaction)
      throw suiteError(
        'QUERY_ERROR',
        'The batch ended the transaction EXPLAIN ANALYZE ran in, so its changes may have been kept.',
        {
          hint: "A COMMIT or ROLLBACK inside the batch, an EXEC's included, ends it. Check the data the batch changed.",
        },
      );
    if (bytes > SHOWPLAN_MAX_BYTES) throw planTooLarge();
    if (failure) throw failure.error;
    return plans;
  }

  /** Plan-only EXPLAIN as a result: each statement's text and its showplan. */
  private async explain(batch: string, options: ExecuteOptions): Promise<ExecuteResult> {
    const documents = await this.showplans(batch, false, options.signal);
    options.onColumns(PLAN_COLUMNS);
    const rows = documents.map((xml): CellValue[] => [
      showplanStatements([xml])
        .map((statement) => statement.text)
        .join('\n'),
      { $t: 'other', v: xml, typeName: 'xml' },
    ]);
    if (rows.length > 0) await options.onRows(rows);
    return { returnedRows: true, rowsAffected: null, command: 'EXPLAIN', lastInsertId: null };
  }

  /**
   * Runs one request under the caller's signal and the statement timeout, which cancels it from sending until it ends,
   * over every result set and every wait for `onRows`. Maps its error.
   */
  private async request(sql: string, signal: AbortSignal, send: () => Promise<void>): Promise<void> {
    // A cancel that came while the session was getting ready (its BEGIN or SAVE TRANSACTION): nothing is sent.
    if (signal.aborted) throw suiteError('CANCELLED', 'The batch was cancelled');
    this.running = true;
    let timedOut = false;
    const stop = () => this.port.cancel();
    signal.addEventListener('abort', stop, { once: true });
    const limit = this.options.statementTimeoutMs;
    const timer =
      limit !== null && limit > 0
        ? setTimeout(() => {
            timedOut = true;
            this.port.cancel();
          }, limit)
        : null;
    try {
      await send();
    } catch (error) {
      throw await this.failure(error, sql, timedOut);
    } finally {
      this.running = false;
      if (timer) clearTimeout(timer);
      signal.removeEventListener('abort', stop);
      if (!this.port.inTransaction()) this.failed = false;
    }
  }

  /** The error, after noting whether it doomed the caller's transaction (XACT_STATE() = -1). */
  private async failure(error: unknown, sql: string, timedOut: boolean): Promise<SuiteErrorException> {
    const open = this.port.inTransaction() && !this.wrapped;
    const mapped = sqlserverError(error, {
      sql,
      password: this.options.password,
      inTransaction: open,
      timedOut,
    });
    if (open && this.port.alive()) {
      const [state] = await rowsOf(this.port, 'SELECT XACT_STATE()').catch(() => []);
      if (Number(state?.[0]) === -1) this.failed = true;
    }
    return mapped;
  }

  /** A batch whose results don't matter; its error, mapped. */
  private async quiet(sql: string): Promise<void> {
    try {
      await this.port.batch(sql, IGNORE);
    } catch (error) {
      throw sqlserverError(error, { sql, password: this.options.password });
    }
  }

  private async scalar(sql: string): Promise<string | null> {
    const rows = await rowsOf(this.port, sql).catch((error: unknown) => {
      throw sqlserverError(error, { sql, password: this.options.password });
    });
    const value = rows[0]?.[0];
    return typeof value === 'string' ? value : null;
  }

  transactionState(): 'idle' | 'active' | 'failed' | 'unknown' {
    if (this.wrapped || !this.port.inTransaction()) return 'idle';
    return this.failed ? 'failed' : 'active';
  }

  currentDatabase(): Promise<string | null> {
    return this.scalar('SELECT DB_NAME()');
  }

  currentSchema(): Promise<string | null> {
    return this.scalar('SELECT SCHEMA_NAME()');
  }

  /** There is no setSchema: a user's default schema is a server setting, not a session one. */
  useDatabase(name: string): Promise<void> {
    return this.quiet(`USE ${quoteIdentifier(name, 'sqlserver')}`);
  }

  isAlive(): boolean {
    return !this.dead && this.port.alive();
  }

  async close(): Promise<void> {
    this.dead = true;
    await this.port.close();
  }
}
