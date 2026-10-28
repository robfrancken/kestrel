import { suiteError, type CsvImportOptions, type ObjectRef, type ToolStatus } from '@suite/contracts';

import { driverInfo } from '../fixtures/drivers';
import { asMockEngine, quoteIdentifier, type MockEngine } from '../fixtures/engines';
import { defineMockHandlers } from '../runtime/define';
import { summarize, summarizeStatements } from '../runtime/safety';
import type { MockState } from '../runtime/state';

// Import, export, backup and restore, simulated: jobs report progress, files land in the mock's in-memory file
// system, and every write path goes through the safety gate first.

const SAMPLE_COLUMNS = ['id', 'name', 'email', 'signed_up'];
const SAMPLE = Array.from({ length: 20 }, (_, i) => [
  String(i + 1),
  `Person ${i + 1}`,
  `person${i + 1}@example.com`,
  `2026-0${(i % 9) + 1}-15`,
]);

function rowsIn(mock: MockState, ref: ObjectRef): number {
  return mock.relation(ref).rows.count();
}

function toolsFor(engine: MockEngine): ToolStatus[] {
  const found = (name: string, version: string): ToolStatus => ({
    name,
    path: `/usr/local/bin/${name}`,
    version,
    compatible: true,
  });
  switch (engine) {
    case 'postgres':
      return [
        found('pg_dump', 'pg_dump (PostgreSQL) 17.2'),
        found('pg_restore', 'pg_restore (PostgreSQL) 17.2'),
        found('psql', 'psql (PostgreSQL) 17.2'),
      ];
    case 'mysql':
      return [found('mysqldump', 'mysqldump  Ver 8.4.3'), found('mysql', 'mysql  Ver 8.4.3')];
    case 'mariadb':
      return [
        found('mariadb-dump', 'mariadb-dump  Ver 11.8.2'),
        found('mariadb', 'mariadb  Ver 11.8.2'),
        {
          name: 'mysqldump',
          path: null,
          version: null,
          compatible: null,
          note: 'Not installed; mariadb-dump is used instead.',
        },
      ];
    case 'sqlite':
      return [];
  }
}

/**
 * Like the core (WP 5.6 plan §2.6): skipping bad rows inside one transaction takes a savepoint per bad row, so an
 * engine without savepoints (Amazon Redshift) refuses the combination.
 */
function refuseWithoutSavepoints(mock: MockState, connectionId: string, options: CsvImportOptions): void {
  if (options.onError !== 'skip' || !options.useTransaction) return;
  const info = mock.open.get(connectionId)?.info;
  if (info?.capabilities.savepoints !== false) return;
  const engine = driverInfo(info.engine)?.displayName ?? info.engine;
  throw suiteError(
    'INVALID_INPUT',
    `${engine} has no savepoints, so bad rows can't be skipped inside one transaction. Import without a transaction, or stop at the first bad row.`,
  );
}

const synthetic = (filePath: string): string =>
  `-- ${filePath}\nCREATE TABLE IF NOT EXISTS imported_rows (id integer primary key, note text);\nINSERT INTO imported_rows (note) VALUES ('one');\nINSERT INTO imported_rows (note) VALUES ('two');`;

export default defineMockHandlers({
  'transfer.export': ({ source, format, filePath }, { mock, origin }) => {
    let connectionId: string;
    let total: number;
    switch (source.kind) {
      case 'table':
        connectionId = source.ref.connectionId;
        total = rowsIn(mock, source.ref);
        break;
      case 'tables':
        connectionId = source.refs[0]?.connectionId ?? '';
        total = source.refs.reduce((sum, ref) => sum + rowsIn(mock, ref), 0);
        break;
      case 'query':
        connectionId = source.connectionId;
        mock.ready(connectionId);
        total = 1000;
        break;
      case 'result': {
        const info = mock.results.info(source.resultId);
        connectionId = mock.results.connectionOf(source.resultId);
        total = info.rowCount;
        break;
      }
    }
    mock.ready(connectionId);
    mock.files.set(filePath, `exported ${total} rows as ${format}\n`);
    return {
      jobId: mock.jobs.start(origin, 'export', {
        connectionId,
        title: `Export to ${filePath}`,
        total,
        unit: 'rows',
        outputPath: filePath,
      }).jobId,
    };
  },
  'transfer.csvPreview': ({ options }) => ({
    encoding: options?.encoding && options.encoding !== 'auto' ? options.encoding : 'utf8',
    delimiter: options?.delimiter && options.delimiter !== 'auto' ? options.delimiter : ',',
    header: options?.header === false ? false : true,
    columns: SAMPLE_COLUMNS,
    sample: SAMPLE,
    inferred: [
      { name: 'id', dataType: 'integer' },
      // Text that is not a number, boolean, date or JSON infers as `text` (WP 2.5 item 3), as the core does.
      { name: 'name', dataType: 'text' },
      { name: 'email', dataType: 'text' },
      { name: 'signed_up', dataType: 'date' },
    ],
    rowEstimate: 1200,
  }),
  'transfer.importCsv': ({ filePath, target, options, confirmationToken }, { mock, origin }) => {
    const connectionId = target.kind === 'existing' ? target.ref.connectionId : [...mock.open.keys()][0];
    if (connectionId === undefined) throw suiteError('INVALID_INPUT', 'Open a connection to import into');
    refuseWithoutSavepoints(mock, connectionId, options);
    const engine = asMockEngine(mock.connection(connectionId).engine);
    const name = target.kind === 'existing' ? target.ref.name : target.table.name;
    const statements = [
      ...(target.kind === 'new' ? [`CREATE TABLE ${quoteIdentifier(engine, name)} (…)`] : []),
      `INSERT INTO ${quoteIdentifier(engine, name)} (…) VALUES (…)`,
    ];
    const gate = mock.tokens.check({
      connectionId,
      sessionKey: 'browse',
      statements: summarizeStatements(statements, engine),
      origin: 'import',
      confirmationToken,
    });
    if ('status' in gate) return gate;
    return {
      jobId: mock.jobs.start(origin, 'importCsv', {
        connectionId,
        title: `Import ${filePath}`,
        total: 1200,
        unit: 'rows',
        outputPath: null,
      }).jobId,
    };
  },
  'transfer.runSqlFile': ({ connectionId, filePath, confirmationToken }, { mock, origin }) => {
    mock.ready(connectionId);
    const engine = asMockEngine(mock.connection(connectionId).engine);
    const statements = summarize(mock.files.get(filePath) ?? synthetic(filePath), engine).slice(0, 1000);
    const gate = mock.tokens.check({
      connectionId,
      sessionKey: 'browse',
      statements,
      origin: 'sqlFile',
      confirmationToken,
    });
    if ('status' in gate) return gate;
    return {
      jobId: mock.jobs.start(origin, 'runSqlFile', {
        connectionId,
        title: `Run ${filePath}`,
        total: statements.length,
        unit: 'statements',
        outputPath: null,
      }).jobId,
    };
  },
  'transfer.tools': ({ connectionId }, { mock }) =>
    toolsFor(asMockEngine(mock.connection(connectionId).engine)),
  'transfer.backup': ({ connectionId, filePath }, { mock, origin }) => {
    mock.ready(connectionId);
    mock.files.set(filePath, '-- mock backup\n');
    return {
      jobId: mock.jobs.start(origin, 'backup', {
        connectionId,
        title: `Back up to ${filePath}`,
        total: 52_428_800,
        unit: 'bytes',
        outputPath: filePath,
      }).jobId,
    };
  },
  'transfer.restore': ({ connectionId, filePath, options, confirmationToken }, { mock, origin }) => {
    const engine = asMockEngine(mock.connection(connectionId).engine);
    // SQLite restores by replacing the file, which the core does only while no session uses it (INVALID_INPUT when
    // open). The others restore through the open connection's endpoint.
    if (engine !== 'sqlite') mock.ready(connectionId);
    else if (mock.open.has(connectionId)) {
      const { name } = mock.connection(connectionId);
      throw suiteError('INVALID_INPUT', `${name} is open`, {
        hint: 'Close the connection to replace its file, or open the backup as a new connection.',
      });
    }
    const statements = summarize(
      `${options.clean ? 'DROP TABLE IF EXISTS restored_rows;\n' : ''}CREATE TABLE restored_rows (id integer);\nINSERT INTO restored_rows VALUES (1);`,
      engine,
    );
    const gate = mock.tokens.check({
      connectionId,
      sessionKey: 'browse',
      statements,
      origin: 'restore',
      confirmationToken,
    });
    if ('status' in gate) return gate;
    return {
      jobId: mock.jobs.start(origin, 'restore', {
        connectionId,
        title: `Restore ${filePath}`,
        total: 52_428_800,
        unit: 'bytes',
        outputPath: null,
      }).jobId,
    };
  },
});
