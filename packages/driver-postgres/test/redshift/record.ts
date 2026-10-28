import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { brand } from '@suite/brand';
import type { ConnectParams, ExecuteOptions } from '@suite/driver-api';

import { connectPostgres } from '#driver-postgres/connect';
import { REDSHIFT_CATALOG_SQL, type RedshiftQuery } from '#driver-postgres/profiles/redshift/introspect/sql';
import type { PostgresSession } from '#driver-postgres/session';
import { parsePostgresUrl } from '#driver-postgres/url';
import { FIXTURES } from './fake-catalog';

// The Redshift fixture recorder (WP 5.6 plan §2.7, approval change 10). It runs only by hand, against the
// maintainer's own cluster (PR 7), never in an automated check:
//
//   read -rs SUITE_REDSHIFT_PASSWORD && export SUITE_REDSHIFT_PASSWORD
//   SUITE_REDSHIFT_RECORD=1 SUITE_REDSHIFT_URL=redshift://<user>@<endpoint>:5439/dev \
//     pnpm test:unit packages/driver-postgres/test/redshift/record.live.test.ts
//
// It runs only with SUITE_REDSHIFT_RECORD=1 and a URL, and never under CI (shouldRecord), so a URL left in a shell
// starts nothing.
// It makes the scratch schema suite_fixtures (and refuses if it exists), creates the fixture objects in it, records
// every catalog query, SHOW statement and plan, and drops the schema. Its hygiene:
// - the password comes only from SUITE_REDSHIFT_PASSWORD: a URL holding one is refused;
// - it keeps only rows of the scratch schema and built-in objects, and writes the owner as `suite`;
// - it writes the endpoint as example.redshift.amazonaws.com, and refuses to write a file fixtureProblems flags;
// - its errors print the step and the SQLSTATE only, never a message, a URL or a row.

const SCRATCH = 'suite_fixtures';
const BUILT_IN = ['pg_catalog', 'information_schema'];
const EXAMPLE_HOST = 'example.redshift.amazonaws.com';
const RAW_PLANS = path.join(import.meta.dirname, 'explain', 'raw');

/** Whether record.live.test.ts runs: asked for by SUITE_REDSHIFT_RECORD=1, with a URL, and never under CI. */
export const shouldRecord = (env: Readonly<Record<string, string | undefined>>): boolean =>
  env['SUITE_REDSHIFT_RECORD'] === '1' && Boolean(env['SUITE_REDSHIFT_URL']) && env['CI'] === undefined;

/** Where to record from: a redshift:// URL without a password. Its errors never echo the URL. */
export function recorderTarget(url: string): { host: string; port: number; user: string; database: string } {
  const { draft } = parsePostgresUrl(url);
  if (draft.engine !== 'redshift') throw new Error('SUITE_REDSHIFT_URL must be a redshift:// URL.');
  if (draft.secrets?.dbPassword !== undefined)
    throw new Error('SUITE_REDSHIFT_URL holds a password: put it in SUITE_REDSHIFT_PASSWORD instead.');
  return {
    host: draft.host ?? '',
    port: draft.port ?? 5439,
    user: draft.user ?? '',
    database: draft.database ?? 'dev',
  };
}

/**
 * The rows a fixture may keep: those of the scratch schema and the built-in ones (by `schema`, a foreign key's
 * `refSchema`, or a schema's `name`), the `dev` database alone, and every owner written as `suite`.
 */
export function keptRows(
  query: RedshiftQuery | 'SHOW',
  rows: Record<string, unknown>[],
  scratch: string,
): Record<string, unknown>[] {
  const allowed = new Set([scratch, ...BUILT_IN]);
  const visible = (value: unknown) =>
    value === null || value === undefined || (typeof value === 'string' && allowed.has(value));
  return rows
    .filter((row) => {
      if (query === 'DATABASES') return row['name'] === 'dev';
      if (query === 'SCHEMAS') return visible(row['name']) && row['name'] !== null;
      return visible(row['schema']) && visible(row['refSchema']);
    })
    .map((row) => ('owner' in row ? { ...row, owner: 'suite' } : row));
}

/** A failed step's line: its name and the SQLSTATE (a driver error's engineCode, else pg's code), or `error`. */
export function errorLine(step: string, error: unknown): string {
  const { engineCode, code } = (error ?? {}) as { engineCode?: unknown; code?: unknown };
  const sqlState = [engineCode, code].find(
    (value): value is string => typeof value === 'string' && /^[0-9A-Z]{5}$/.test(value),
  );
  return `${step}: ${sqlState ?? 'error'}`;
}

/** `text` with the cluster's endpoint written as example.redshift.amazonaws.com. */
export const scrubbed = (text: string, host: string): string =>
  host === '' ? text : text.split(host).join(EXAMPLE_HOST);

/** What a fixture must never hold: an ARN, an account id, an AWS host but the example, an IAM user name. */
export function fixtureProblems(text: string): string[] {
  const problems: string[] = [];
  if (/arn:aws/i.test(text)) problems.push('an ARN');
  // After a dot too (`w.123456789012.us-east-1`), but not a decimal's fraction.
  if (/(?<!\d)(?<!\d\.)\d{12}(?!\d)/.test(text)) problems.push('a 12-digit number (an account id?)');
  if ((text.match(/[a-z0-9.-]*amazonaws\.com/gi) ?? []).some((host) => host.toLowerCase() !== EXAMPLE_HOST))
    problems.push('an AWS host name');
  if (/\bIAM[AR]?:/.test(text)) problems.push('an IAM user name');
  return problems;
}

/** fixtureProblems for every file under `folder`, as `<path>: <problem>`. */
export function folderProblems(folder: string): string[] {
  const problems: string[] = [];
  const visit = (dir: string) => {
    for (const name of readdirSync(dir).sort()) {
      const file = path.join(dir, name);
      if (statSync(file).isDirectory()) visit(file);
      else
        for (const problem of fixtureProblems(readFileSync(file, 'utf8')))
          problems.push(`${path.relative(folder, file)}: ${problem}`);
    }
  };
  visit(folder);
  return problems;
}

const SETUP = [
  `CREATE SCHEMA ${SCRATCH}`,
  `CREATE TABLE ${SCRATCH}.customers (id INTEGER NOT NULL, name VARCHAR(256), PRIMARY KEY (id)) DISTSTYLE ALL`,
  `CREATE TABLE ${SCRATCH}.orders (id BIGINT IDENTITY(1, 1) NOT NULL,
     customer_id INTEGER NOT NULL REFERENCES ${SCRATCH}.customers (id), created_at TIMESTAMP,
     total NUMERIC(12,2) DEFAULT 0, status VARCHAR(20) DEFAULT 'new', PRIMARY KEY (id), UNIQUE (status, id))
   DISTSTYLE KEY DISTKEY (customer_id) COMPOUND SORTKEY (created_at, id)`,
  `COMMENT ON TABLE ${SCRATCH}.orders IS 'Orders placed'`,
  `COMMENT ON COLUMN ${SCRATCH}.orders.total IS 'Order total'`,
  `CREATE TABLE ${SCRATCH}.events (a INTEGER, b VARCHAR(256)) DISTSTYLE EVEN`,
  `CREATE TABLE ${SCRATCH}.clicks (a INTEGER, b INTEGER, c SUPER) INTERLEAVED SORTKEY (a, b)`,
  `CREATE VIEW ${SCRATCH}.recent_orders AS SELECT id, total FROM ${SCRATCH}.orders
   WHERE created_at > getdate() - INTERVAL '7 days'`,
  `CREATE MATERIALIZED VIEW ${SCRATCH}.order_totals AS
   SELECT customer_id, sum(total) AS total FROM ${SCRATCH}.orders GROUP BY customer_id`,
  `CREATE FUNCTION ${SCRATCH}.f_add (integer, integer) RETURNS integer STABLE AS $$ SELECT $1 + $2 $$ LANGUAGE sql`,
  `CREATE PROCEDURE ${SCRATCH}.refresh_totals() AS $$ BEGIN REFRESH MATERIALIZED VIEW ${SCRATCH}.order_totals; END; $$
   LANGUAGE plpgsql`,
];

const RELATIONS = ['orders', 'customers', 'events', 'clicks', 'recent_orders', 'order_totals'];

/** The fixture queries' plans, as raw/recorded-<name>.txt. */
const PLANS: Record<string, string> = {
  join: `SELECT c.name, sum(o.total) FROM ${SCRATCH}.orders o JOIN ${SCRATCH}.customers c ON c.id = o.customer_id
GROUP BY c.name`,
  scan: `SELECT * FROM ${SCRATCH}.events WHERE b = 'x'`,
};

const discard: ExecuteOptions = {
  signal: new AbortController().signal,
  batchSize: 1000,
  onColumns: () => undefined,
  onRows: () => Promise.resolve(),
};

/** Runs `run` as the step `name`: a failure becomes errorLine's line, and nothing else. */
async function step<T>(name: string, run: () => Promise<T>): Promise<T> {
  // The error itself never travels on, not even as a cause: its message may name the endpoint or a row.
  let line: string;
  try {
    return await run();
  } catch (error) {
    line = errorLine(name, error);
  }
  throw new Error(line);
}

/** Writes `content` to `file` under the fixtures or the raw plans, scrubbed, unless fixtureProblems flags it. */
function write(file: string, content: string, host: string): void {
  const resolved = path.resolve(file);
  if (![FIXTURES, RAW_PLANS].some((root) => resolved.startsWith(`${path.resolve(root)}${path.sep}`)))
    throw new Error(
      `The recorder writes only under test/fixtures/redshift/ and the raw plans: ${path.basename(file)}`,
    );
  const text = scrubbed(content, host);
  const problems = fixtureProblems(text);
  if (problems.length > 0)
    throw new Error(`${path.basename(file)} would hold ${problems.join(', ')}: not written.`);
  mkdirSync(path.dirname(resolved), { recursive: true });
  writeFileSync(resolved, text);
}

/** What recordFrom needs of a session: a fake one in the tests. */
export type RecorderSession = {
  catalog: Pick<PostgresSession['catalog'], 'rows'>;
} & Pick<PostgresSession, 'execute' | 'close'>;

/** Records every fixture from the cluster SUITE_REDSHIFT_URL names. */
export async function record(): Promise<void> {
  const url = process.env['SUITE_REDSHIFT_URL'];
  const password = process.env['SUITE_REDSHIFT_PASSWORD'];
  if (!url || !password) throw new Error('Set SUITE_REDSHIFT_URL and SUITE_REDSHIFT_PASSWORD.');
  const target = recorderTarget(url);
  const params: ConnectParams = {
    host: target.host,
    port: target.port,
    socketPath: null,
    user: target.user,
    password,
    database: target.database,
    file: null,
    ssl: { mode: 'verify-full', ca: null, cert: null, key: null, servername: null },
    options: { search_path: SCRATCH },
    readOnly: false,
    applicationName: brand.name,
    connectTimeoutMs: 30_000,
    statementTimeoutMs: 120_000,
  };
  const session: PostgresSession = await step('connect', () =>
    connectPostgres(params, new AbortController().signal, 'redshift'),
  );
  await recordFrom(session, target.host);
}

/**
 * Records every fixture over `session`, then closes it. It drops the scratch schema only once it has made it: never
 * one that existed already, nor one its CREATE SCHEMA failed on.
 */
export async function recordFrom(session: RecorderSession, host: string): Promise<void> {
  const catalog = session.catalog;
  let created = false;
  try {
    const [{ version } = { version: '' }] = await step('version', () =>
      catalog.rows<{ version: string }>('SELECT version() AS version'),
    );
    const existing = await step('scratch', () => catalog.rows(REDSHIFT_CATALOG_SQL.SCHEMAS));
    if (existing.some((row) => (row as { name?: string }).name === SCRATCH))
      throw new Error(`The schema ${SCRATCH} exists already: drop it, or record elsewhere.`);
    for (const [i, sql] of SETUP.entries()) {
      await step(`setup ${i + 1}`, () => session.execute(sql, discard));
      created = true;
    }
    const source = `recorded ${new Date().toISOString().slice(0, 10)} ${version}`;

    const answers = new Map<RedshiftQuery, { params: unknown[]; rows: Record<string, unknown>[] }[]>();
    const ask = async (query: RedshiftQuery, args: unknown[] = []) => {
      const rows = await step(query, () =>
        catalog.rows<Record<string, unknown>>(REDSHIFT_CATALOG_SQL[query], args),
      );
      const kept = keptRows(query, rows, SCRATCH);
      answers.set(query, [...(answers.get(query) ?? []), { params: args, rows: kept }]);
      return kept;
    };
    await ask('DATABASES');
    await ask('SCHEMAS');
    await ask('SCOPE');
    for (const query of ['RELATIONS', 'MATVIEWS', 'ROUTINES', 'COMPLETION_COLUMNS'] as const)
      await ask(query, [SCRATCH]);
    for (const name of [...RELATIONS, 'missing']) {
      const [relation] = await ask('RELATION', [SCRATCH, name]);
      if (!relation) continue;
      const oid = typeof relation['oid'] === 'string' ? relation['oid'] : '';
      await ask('COLUMNS', [oid]);
      for (const constraint of await ask('CONSTRAINTS', [oid]))
        if (typeof constraint['refOid'] === 'string') await ask('REF_COLUMNS', [constraint['refOid']]);
    }
    for (const [query, list] of answers)
      write(
        path.join(FIXTURES, 'catalog', `${query}.json`),
        `${JSON.stringify({ source, answers: list }, null, 2)}\n`,
        host,
      );

    const statements: { sql: string; rows: Record<string, unknown>[] }[] = [];
    for (const sql of [
      `SHOW TABLE "${SCRATCH}"."orders"`,
      `SHOW VIEW "${SCRATCH}"."recent_orders"`,
      `SHOW PROCEDURE "${SCRATCH}"."refresh_totals"()`,
    ])
      statements.push({ sql, rows: await step('SHOW', () => catalog.rows<Record<string, unknown>>(sql)) });
    write(
      path.join(FIXTURES, 'catalog', 'SHOW.json'),
      `${JSON.stringify({ source, statements }, null, 2)}\n`,
      host,
    );

    for (const [name, sql] of Object.entries(PLANS)) {
      const rows = await step(`plan ${name}`, () => catalog.rows<Record<string, unknown>>(`EXPLAIN ${sql}`));
      write(
        path.join(RAW_PLANS, `recorded-${name}.txt`),
        rows
          .map((row) => {
            const cell = Object.values(row)[0];
            return typeof cell === 'string' ? cell : '';
          })
          .join('\n'),
        host,
      );
    }
  } finally {
    if (created)
      await step('cleanup', () => session.execute(`DROP SCHEMA IF EXISTS ${SCRATCH} CASCADE`, discard)).catch(
        () => undefined,
      );
    await session.close();
  }
}
