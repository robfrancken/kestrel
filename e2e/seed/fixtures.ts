import type { CellValue, SuiteError } from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';

// Fixture data and a SQL runner over the core client (WP 2.9 item 2). Everything goes through `query.run`, so the
// core's safety gate sees it. The fixture is a small subset of the drivers' conformance objects (02 §7.6), with the
// same names, so specs can rely on `suite_customers` and `suite_orders` on every engine.

export type FixtureEngine = 'sqlite' | 'postgres' | 'mysql' | 'mariadb';

const CUSTOMERS = `INSERT INTO suite_customers (id, email, name) VALUES
  (1, 'ada@example.com', 'Ada'), (2, 'grace@example.com', 'Grace'), (3, 'linus@example.com', 'Linus')`;
const ORDERS = `INSERT INTO suite_orders (id, customer_id, amount) VALUES (1, 1, 12.5), (2, 1, 7), (3, 2, 30)`;

const mysqlFixture = [
  'CREATE TABLE suite_customers (id INT PRIMARY KEY, email VARCHAR(200) NOT NULL UNIQUE, name VARCHAR(200) NOT NULL)',
  `CREATE TABLE suite_orders (id INT PRIMARY KEY, customer_id INT NOT NULL, amount DECIMAL(10, 2) NOT NULL,
    FOREIGN KEY (customer_id) REFERENCES suite_customers (id) ON DELETE CASCADE)`,
  CUSTOMERS,
  ORDERS,
];

export const FIXTURE_SQL: Record<FixtureEngine, string[]> = {
  sqlite: [
    'CREATE TABLE suite_customers (id INTEGER PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL)',
    `CREATE TABLE suite_orders (id INTEGER PRIMARY KEY, customer_id INTEGER NOT NULL
      REFERENCES suite_customers (id) ON DELETE CASCADE, amount NUMERIC NOT NULL)`,
    CUSTOMERS,
    ORDERS,
  ],
  postgres: [
    'CREATE TABLE suite_customers (id INTEGER PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL)',
    `CREATE TABLE suite_orders (id INTEGER PRIMARY KEY, customer_id INTEGER NOT NULL
      REFERENCES suite_customers (id) ON DELETE CASCADE, amount NUMERIC(10, 2) NOT NULL)`,
    CUSTOMERS,
    ORDERS,
  ],
  mysql: mysqlFixture,
  mariadb: mysqlFixture,
};

export interface StatementOutcome {
  status: 'ok' | 'error' | 'cancelled' | 'skipped';
  error: SuiteError | null;
  rowsAffected: number | null;
  /** The statement's rows, when it returned a result set (at most 5,000). */
  rows: CellValue[][] | null;
}

/** Opens the connection unless it is open already (the core runs queries only on open connections). */
export async function openConnection(core: CoreClient, connectionId: string): Promise<void> {
  const { state } = await core.connections.state({ id: connectionId });
  if (state !== 'ready') await core.connections.open({ id: connectionId });
}

export class SqlError extends Error {
  constructor(
    readonly sql: string,
    readonly error: SuiteError,
  ) {
    super(`${error.code}: ${error.message}\n  in: ${sql}`);
  }
}

/**
 * Runs `sql` (one or more statements) on a seeding session of the connection and waits for the run to finish.
 * Throws a SqlError on the first failing statement, and an Error if the safety gate asks for confirmation: seed
 * through connections whose safe mode lets the SQL through.
 */
export async function runSql(
  core: CoreClient,
  connectionId: string,
  sql: string,
  options: { database?: string | null; sessionKey?: `tab:${string}`; timeoutMs?: number } = {},
): Promise<StatementOutcome[]> {
  const timeoutMs = options.timeoutMs ?? 120_000;
  const finished = new Map<
    string,
    {
      index: number;
      status: StatementOutcome['status'];
      error: SuiteError | null;
      rowsAffected: number | null;
      resultId: string | null;
    }[]
  >();
  const runDone = new Map<string, () => void>();
  const offStatement = core.on('query.statementFinished', (event) => {
    const list = finished.get(event.runId) ?? [];
    list.push(event);
    finished.set(event.runId, list);
  });
  const doneRuns = new Set<string>();
  const offRun = core.on('query.runFinished', (event) => {
    doneRuns.add(event.runId);
    runDone.get(event.runId)?.();
  });
  try {
    await openConnection(core, connectionId);
    const started = await core.query.run({
      connectionId,
      sessionKey: options.sessionKey ?? 'tab:e2e-seed',
      database: options.database,
      sql,
      sqlOffset: 0,
      options: { stopOnError: true },
    });
    if (started.status !== 'started')
      throw new Error(
        `The safety gate asked to confirm this seeding SQL; use a connection with safe mode off:\n${sql}`,
      );
    if (!doneRuns.has(started.runId)) {
      // A run whose end never arrives (the port went away, the core hung) fails the test instead of hanging it.
      let timer: NodeJS.Timeout | undefined;
      try {
        await new Promise<void>((resolve, reject) => {
          runDone.set(started.runId, resolve);
          timer = setTimeout(
            () => reject(new Error(`The SQL did not finish within ${timeoutMs} ms:\n${sql}`)),
            timeoutMs,
          );
        });
      } finally {
        clearTimeout(timer);
      }
    }
    const statements = (finished.get(started.runId) ?? []).sort((a, b) => a.index - b.index);
    const outcomes: StatementOutcome[] = [];
    for (const statement of statements) {
      if (statement.status === 'error' && statement.error) throw new SqlError(sql, statement.error);
      let rows: CellValue[][] | null = null;
      if (statement.resultId) {
        rows = (await core.results.rows({ resultId: statement.resultId, offset: 0, limit: 5000 })).rows;
        await core.results.close({ resultIds: [statement.resultId] });
      }
      outcomes.push({
        status: statement.status,
        error: statement.error,
        rowsAffected: statement.rowsAffected,
        rows,
      });
    }
    return outcomes;
  } finally {
    offStatement();
    offRun();
  }
}

/** A cell for assertions: big integers and decimals as their text, other values as they are. */
export function plainCell(value: CellValue): unknown {
  if (value !== null && typeof value === 'object' && (value.$t === 'bigint' || value.$t === 'decimal'))
    return value.v;
  return value;
}

/** The rows of the last statement that returned rows, as plain values. */
export async function querySql(
  core: CoreClient,
  connectionId: string,
  sql: string,
  options: { database?: string | null } = {},
): Promise<unknown[][]> {
  const outcomes = await runSql(core, connectionId, sql, options);
  const last = outcomes.filter((outcome) => outcome.rows !== null).at(-1);
  if (!last?.rows) throw new Error(`No statement returned rows: ${sql}`);
  return last.rows.map((row) => row.map(plainCell));
}

/** Creates the fixture tables and rows in the connection's database. */
export async function loadFixture(
  core: CoreClient,
  connectionId: string,
  engine: FixtureEngine,
  options: { database?: string | null } = {},
): Promise<void> {
  await runSql(core, connectionId, FIXTURE_SQL[engine].join(';\n'), options);
}
