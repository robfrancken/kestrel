import {
  LOCKS_MAX,
  PROCESS_QUERY_MAX_BYTES,
  ServerLockSchema,
  ServerProcessSchema,
  ServerStatusSchema,
} from '@suite/contracts';
import type { DriverSession, IntrospectionStatement } from '@suite/driver-api';
import { describe, expect, it } from 'vitest';

import { processListMysql } from '../src/activity';
import { listLocks } from '../src/activity/locks';
import {
  listProcesses,
  processesSql,
  toServerProcess,
  type MysqlProcessRow,
} from '../src/activity/processes';
import { serverStatus } from '../src/activity/status';
import { serverVariables } from '../src/activity/variables';
import { mariadbDescriptor, mysqlDescriptor } from '../src/descriptor';
import type { Flavor } from '../src/flavor';
import type { CatalogSession } from '../src/introspect/catalog';

// Server activity on MySQL and MariaDB (WP 5.10 plan §2.2, Task 3.1): the process list with its transactions and
// blockers, locks, the status summary and the variables browser, each mapped to the contract's shapes.

const row = (overrides: Partial<MysqlProcessRow> = {}): MysqlProcessRow => ({
  id: '4101',
  user: 'shop_app',
  host: '10.0.4.17:51234',
  database: 'shop',
  command: 'Query',
  timeMs: 1234.6,
  state: 'executing',
  info: 'SELECT 1',
  queryStartedAt: '2026-10-22T10:01:00Z',
  own: false,
  trxState: null,
  blockedBy: [],
  ...overrides,
});

interface Answer {
  rows?: (string | null)[][];
  fields?: string[];
  /** A server error, as mysql2 raises it. */
  errno?: number;
  /** The connection drops. */
  lost?: true;
}

const serverError = (errno: number) =>
  Object.assign(new Error(`server error ${errno}`), { errno, sqlState: '42000', code: 'ER_X' });

/** A catalog session whose connection answers each statement with `answer(sql)`, recording what it was sent. */
function fakeSession(
  answer: (sql: string) => Answer = () => ({}),
  flavor: Flavor = 'mysql',
  version = 80043,
) {
  const sent: string[] = [];
  const connection = {
    query(
      { sql }: { sql: string },
      callback: (error: Error | null, rows?: unknown, fields?: unknown) => void,
    ) {
      sent.push(sql);
      const { rows = [], fields = [], errno, lost } = answer(sql);
      if (lost) return callback(Object.assign(new Error('lost'), { code: 'PROTOCOL_CONNECTION_LOST' }));
      if (errno !== undefined) return callback(serverError(errno));
      callback(
        null,
        rows.map((cells) => cells.map((cell) => (cell === null ? null : Buffer.from(cell)))),
        fields.map((name) => ({ name })),
      );
    },
  };
  const session = {
    connection,
    server: { version: '', versionNumber: version, flavor, sqlMode: '' },
    currentDatabase: () => Promise.resolve('shop'),
  } as unknown as CatalogSession;
  return { session, sent };
}

/** A process list row as PROCESSES_SQL selects it. */
const listed = (id: string, command = 'Query', state = 'executing', own = '0'): (string | null)[] => [
  id,
  'shop_app',
  '10.0.4.17:51234',
  'shop',
  command,
  '2000',
  state,
  command === 'Sleep' ? null : `UPDATE t SET a = ${id}`,
  command === 'Sleep' ? null : '2026-10-22T10:01:00Z',
  own,
];

describe('toServerProcess', () => {
  it('maps commands to states', () => {
    expect(toServerProcess(row()).state).toBe('active');
    expect(toServerProcess(row({ command: 'Execute' })).state).toBe('active');
    expect(toServerProcess(row({ trxState: 'LOCK WAIT', state: 'updating' })).state).toBe('waiting');
    expect(toServerProcess(row({ state: 'Waiting for table metadata lock' })).state).toBe('waiting');
    expect(toServerProcess(row({ blockedBy: ['4100'] })).state).toBe('waiting');
    expect(toServerProcess(row({ command: 'Sleep', state: '', info: null })).state).toBe('idle');
    expect(toServerProcess(row({ command: 'Sleep', state: '', trxState: 'RUNNING' })).state).toBe(
      'idleInTransaction',
    );
    expect(toServerProcess(row({ command: 'Connect' })).state).toBe('other');
    expect(toServerProcess(row({ command: 'Killed' })).state).toBe('other');
  });

  it('marks server threads as background', () => {
    expect(toServerProcess(row({ command: 'Daemon', user: 'event_scheduler' })).background).toBe(true);
    expect(toServerProcess(row({ command: 'Binlog Dump' })).background).toBe(true);
    expect(toServerProcess(row({ command: 'Binlog Dump GTID' })).background).toBe(true);
    expect(toServerProcess(row({ command: 'Connect', user: 'system user' })).background).toBe(true);
    expect(toServerProcess(row({ command: 'Slave_SQL' })).background).toBe(true);
    expect(toServerProcess(row()).background).toBe(false);
  });

  it('cuts INFO at 16 KiB in UTF-8, on a character', () => {
    const cut = toServerProcess(row({ info: 'é'.repeat(20_000) }));
    expect(new TextEncoder().encode(cut.query ?? '').length).toBeLessThanOrEqual(PROCESS_QUERY_MAX_BYTES);
    expect(cut.query).toBe('é'.repeat(PROCESS_QUERY_MAX_BYTES / 2));
    expect(cut.queryTruncated).toBe(true);
    expect(toServerProcess(row({ info: 'SELECT 1' }))).toMatchObject({
      query: 'SELECT 1',
      queryTruncated: false,
    });
    expect(toServerProcess(row({ info: null })).query).toBeNull();
  });

  it('reads INFO one character past the cap, so a query cut by the server still reads as truncated', () => {
    for (const source of ['performance_schema.processlist', 'information_schema.PROCESSLIST'] as const)
      expect(processesSql(source, false)).toContain(`LEFT(p.INFO, ${PROCESS_QUERY_MAX_BYTES + 1})`);
    // What LEFT returns for a longer ASCII query, and for one that fits exactly.
    expect(toServerProcess(row({ info: 'x'.repeat(PROCESS_QUERY_MAX_BYTES + 1) })).queryTruncated).toBe(true);
    expect(toServerProcess(row({ info: 'x'.repeat(PROCESS_QUERY_MAX_BYTES) })).queryTruncated).toBe(false);
  });

  it('counts the time in the current state only while active, waiting or in a transaction', () => {
    expect(toServerProcess(row({ timeMs: 1234.6 })).durationMs).toBe(1235);
    expect(toServerProcess(row({ command: 'Sleep', trxState: 'RUNNING', timeMs: 95_000 })).durationMs).toBe(
      95_000,
    );
    expect(toServerProcess(row({ command: 'Sleep', timeMs: 95_000 })).durationMs).toBeNull();
    expect(toServerProcess(row({ command: 'Daemon', timeMs: 95_000 })).durationMs).toBeNull();
    expect(toServerProcess(row({ timeMs: null })).durationMs).toBeNull();
  });

  it('keeps what the contract asks for, valid against its schema', () => {
    const process = toServerProcess(row({ host: '', state: '', blockedBy: ['4100'], own: true }));
    expect(process).toEqual({
      id: '4101',
      user: 'shop_app',
      database: 'shop',
      clientAddress: null,
      applicationName: null,
      state: 'waiting',
      query: 'SELECT 1',
      queryTruncated: false,
      backendStartedAt: null,
      queryStartedAt: '2026-10-22T10:01:00Z',
      durationMs: 1235,
      wait: null,
      blockedBy: ['4100'],
      background: false,
      own: true,
    });
    expect(ServerProcessSchema.safeParse(process).success).toBe(true);
    expect(toServerProcess(row()).wait).toBe('executing');
  });
});

describe('listProcesses', () => {
  it('reads performance_schema.processlist on MySQL, with TIME in seconds', async () => {
    const { session, sent } = fakeSession((sql) =>
      sql.includes('processlist') ? { rows: [listed('7', 'Query', 'executing', '1')] } : {},
    );
    const [process] = await listProcesses(session);
    expect(sent[0]).toContain('FROM performance_schema.processlist');
    expect(sent[0]).toContain('p.TIME * 1000');
    expect(sent[0]).not.toContain('TIME_MS');
    expect(process).toMatchObject({ id: '7', own: true, durationMs: 2000, state: 'active' });
  });

  it('reads information_schema.PROCESSLIST with TIME_MS on MariaDB', async () => {
    const { session, sent } = fakeSession(
      (sql) => (sql.includes('PROCESSLIST') ? { rows: [listed('7')] } : {}),
      'mariadb',
      110803,
    );
    await listProcesses(session);
    expect(sent[0]).toContain('FROM information_schema.PROCESSLIST');
    expect(sent[0]).toContain('TIME_MS');
  });

  it.each([
    ['denied', { errno: 1142 }],
    ['missing (before 8.0.22)', { errno: 1146 }],
    ['empty (performance_schema off)', { rows: [] }],
  ])('falls back to information_schema when performance_schema.processlist is %s', async (_, failure) => {
    const { session, sent } = fakeSession((sql) =>
      sql.includes('performance_schema.processlist')
        ? failure
        : sql.includes('information_schema.PROCESSLIST')
          ? { rows: [listed('7')] }
          : {},
    );
    expect((await listProcesses(session)).map((process) => process.id)).toEqual(['7']);
    expect(sent[1]).toContain('FROM information_schema.PROCESSLIST');
    expect(sent[1]).toContain('p.TIME * 1000');
  });

  it('marks sessions in a transaction from INNODB_TRX, and asks for blockers only when one may wait', async () => {
    const { session, sent } = fakeSession((sql) => {
      if (sql.includes('processlist')) return { rows: [listed('7'), listed('8', 'Sleep', '')] };
      if (sql.includes('INNODB_TRX')) return { rows: [['8', 'RUNNING']] };
      return {};
    });
    const processes = await listProcesses(session);
    expect(processes.map((process) => process.state)).toEqual(['active', 'idleInTransaction']);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toContain('information_schema.INNODB_TRX');
  });

  it('names the blockers of a lock wait from data_lock_waits and metadata_locks on MySQL', async () => {
    const { session, sent } = fakeSession((sql) => {
      if (sql.includes('processlist'))
        return {
          rows: [listed('7', 'Query', 'updating'), listed('8', 'Sleep', ''), listed('9'), listed('10')],
        };
      if (sql.includes('INNODB_TRX'))
        return {
          rows: [
            ['7', 'LOCK WAIT'],
            ['8', 'RUNNING'],
          ],
        };
      if (sql.includes('data_lock_waits'))
        return {
          rows: [
            ['7', '8'],
            ['7', '8'],
            ['9', '10'],
          ],
        };
      return {};
    });
    const processes = await listProcesses(session);
    expect(sent[2]).toContain('performance_schema.data_lock_waits');
    expect(sent[2]).toContain('performance_schema.metadata_locks');
    expect(processes.find((process) => process.id === '7')).toMatchObject({
      state: 'waiting',
      blockedBy: ['8'],
    });
    expect(processes.find((process) => process.id === '9')).toMatchObject({
      state: 'waiting',
      blockedBy: ['10'],
    });
    expect(processes.find((process) => process.id === '8')?.blockedBy).toEqual([]);
  });

  it('names the blockers from INNODB_LOCK_WAITS on MariaDB', async () => {
    const { session, sent } = fakeSession(
      (sql) => {
        if (sql.includes('PROCESSLIST')) return { rows: [listed('7'), listed('8', 'Sleep', '')] };
        if (sql.includes('INNODB_LOCK_WAITS')) return { rows: [['7', '8']] };
        if (sql.includes('INNODB_TRX'))
          return {
            rows: [
              ['7', 'LOCK WAIT'],
              ['8', 'RUNNING'],
            ],
          };
        return {};
      },
      'mariadb',
      110803,
    );
    const processes = await listProcesses(session);
    expect(sent[2]).toContain('information_schema.INNODB_LOCK_WAITS');
    expect(processes[0]).toMatchObject({ state: 'waiting', blockedBy: ['8'] });
  });

  it("leaves blockedBy empty when the account can't read a blocker source, and never fails the list", async () => {
    const { session } = fakeSession((sql) => {
      if (sql.includes('processlist'))
        return { rows: [listed('7', 'Query', 'Waiting for table metadata lock')] };
      if (sql.includes('INNODB_TRX')) return { errno: 1227 };
      return { errno: 1142 };
    });
    expect(await listProcesses(session)).toMatchObject([{ id: '7', state: 'waiting', blockedBy: [] }]);
  });

  it('fails the list when the connection fails', async () => {
    const { session } = fakeSession(() => ({ lost: true }));
    await expect(listProcesses(session)).rejects.toMatchObject({ code: 'CONNECTION_LOST' });
  });

  it('reports each statement it sends', async () => {
    const { session } = fakeSession((sql) =>
      sql.includes('processlist') ? { rows: [listed('7')] } : { rows: [] },
    );
    const statements: IntrospectionStatement[] = [];
    // processListMysql takes a MysqlSession; the fake stands in for one.
    Object.setPrototypeOf(session, (await import('../src/session')).MysqlSession.prototype);
    await processListMysql(session as unknown as DriverSession, {
      onStatement: (statement) => statements.push(statement),
    });
    expect(statements.map((statement) => statement.sql)).toHaveLength(2);
    expect(statements[0]?.rowCount).toBe(1);
  });
});

describe('listLocks', () => {
  it('reads data locks and metadata locks on MySQL, naming tables outside the system databases', async () => {
    const { session, sent } = fakeSession((sql) => {
      if (sql.includes('performance_schema.data_locks'))
        return {
          rows: [
            ['7', 'TABLE', 'IX', '1', 'shop', 'orders'],
            ['8', 'RECORD', 'X,REC_NOT_GAP', '0', 'shop', 'orders'],
          ],
        };
      if (sql.includes('metadata_locks'))
        return {
          rows: [
            ['7', 'TABLE', 'SHARED_WRITE', 'GRANTED', 'shop', 'orders'],
            ['9', 'TABLE', 'SHARED_READ', 'GRANTED', 'performance_schema', 'metadata_locks'],
            ['8', 'GLOBAL', 'INTENTION_EXCLUSIVE', 'PENDING', null, null],
          ],
        };
      return {};
    });
    const locks = await listLocks(session);
    expect(sent).toHaveLength(2);
    const orders = { connectionId: '', database: 'shop', schema: null, name: 'orders', kind: 'table' };
    expect(locks).toEqual([
      { processId: '7', lockType: 'TABLE', mode: 'IX', granted: true, relation: orders },
      { processId: '8', lockType: 'RECORD', mode: 'X,REC_NOT_GAP', granted: false, relation: orders },
      { processId: '7', lockType: 'METADATA TABLE', mode: 'SHARED_WRITE', granted: true, relation: orders },
      { processId: '9', lockType: 'METADATA TABLE', mode: 'SHARED_READ', granted: true, relation: null },
      {
        processId: '8',
        lockType: 'METADATA GLOBAL',
        mode: 'INTENTION_EXCLUSIVE',
        granted: false,
        relation: null,
      },
    ]);
    for (const lock of locks) expect(ServerLockSchema.safeParse(lock).success).toBe(true);
  });

  it('reads at most one lock past the cap in each statement, so the list still says it was cut', async () => {
    for (const [flavor, statements] of [
      ['mysql', 2],
      ['mariadb', 1],
    ] as const) {
      const { session, sent } = fakeSession(() => ({}), flavor, flavor === 'mysql' ? 80043 : 110803);
      await listLocks(session);
      expect(sent).toHaveLength(statements);
      for (const sql of sent) expect(sql.trimEnd().endsWith(`LIMIT ${LOCKS_MAX + 1}`), sql).toBe(true);
    }
  });

  it("reads InnoDB's locks in a wait on MariaDB, with the table they're on", async () => {
    const { session, sent } = fakeSession(
      (sql) =>
        sql.includes('INNODB_LOCKS')
          ? {
              rows: [
                ['7', 'RECORD', 'X', '0', '`shop`.`order``s`'],
                ['8', 'RECORD', 'X', '1', '`shop`.`order``s`'],
                ['9', 'TABLE', 'IX', '1', 'not a quoted name'],
              ],
            }
          : {},
      'mariadb',
      110803,
    );
    const locks = await listLocks(session);
    expect(sent).toHaveLength(1);
    expect(locks[0]).toEqual({
      processId: '7',
      lockType: 'RECORD',
      mode: 'X',
      granted: false,
      relation: { connectionId: '', database: 'shop', schema: null, name: 'order`s', kind: 'table' },
    });
    expect(locks[1]?.granted).toBe(true);
    expect(locks[2]?.relation).toBeNull();
  });
});

describe('serverStatus', () => {
  const statusAnswer =
    (overrides: { grantees?: string[]; replica?: Answer; cipher?: string } = {}) =>
    (sql: string): Answer => {
      if (sql.startsWith('SELECT VERSION()')) return { rows: [['8.0.43', '151', '1', 'shop_app@%']] };
      if (sql.includes('USER_PRIVILEGES'))
        return { rows: (overrides.grantees ?? ["'shop_app'@'%'"]).map((grantee) => [grantee]) };
      if (sql.startsWith('SHOW SESSION STATUS'))
        return {
          rows: [
            ['Ssl_cipher', overrides.cipher ?? 'TLS_AES_256_GCM_SHA384'],
            ['Threads_connected', '12'],
            ['Uptime', '86400'],
          ],
        };
      if (sql.startsWith('SHOW REPLICA STATUS') || sql.startsWith('SHOW SLAVE STATUS'))
        return overrides.replica ?? {};
      return {};
    };

  it('summarises the server', async () => {
    const { session, sent } = fakeSession(statusAnswer());
    const status = await serverStatus(session);
    expect(status).toEqual({
      version: 'MySQL 8.0.43',
      uptimeSeconds: 86400,
      connections: { current: 12, max: 151 },
      replica: null,
      ssl: true,
      features: ['performance_schema'],
      limitedBy: null,
    });
    expect(ServerStatusSchema.safeParse(status).success).toBe(true);
    expect(sent).toHaveLength(4);
    expect(sent[3]).toBe('SHOW REPLICA STATUS');
  });

  it('names PROCESS when the account lacks it, even if it can read other accounts grants (K1)', async () => {
    const limitedBy = async (grantees: string[]) =>
      (await serverStatus(fakeSession(statusAnswer({ grantees })).session)).limitedBy;
    expect(await limitedBy([])).toBe('PROCESS');
    expect(await limitedBy(["'root'@'localhost'"])).toBe('PROCESS');
    expect(await limitedBy(["'root'@'localhost'", "'shop_app'@'%'"])).toBeNull();
  });

  it('reads a replica and its lag, and leaves the role out when the account may not ask', async () => {
    const replica = { fields: ['Replica_IO_State', 'Seconds_Behind_Source'], rows: [['Waiting', '3']] };
    expect((await serverStatus(fakeSession(statusAnswer({ replica })).session)).replica).toEqual({
      role: 'replica',
      lagSeconds: 3,
    });
    const stopped = { fields: ['Slave_IO_State', 'Seconds_Behind_Master'], rows: [['', null]] };
    expect((await serverStatus(fakeSession(statusAnswer({ replica: stopped })).session)).replica).toEqual({
      role: 'replica',
      lagSeconds: null,
    });
    expect(
      (await serverStatus(fakeSession(statusAnswer({ replica: { errno: 1227 } })).session)).replica,
    ).toBeNull();
  });

  it('asks SHOW SLAVE STATUS of servers older than SHOW REPLICA STATUS', async () => {
    const mysql80 = fakeSession(statusAnswer(), 'mysql', 80021);
    await serverStatus(mysql80.session);
    expect(mysql80.sent[3]).toBe('SHOW SLAVE STATUS');
    const mariadb = fakeSession(statusAnswer(), 'mariadb', 100500);
    await serverStatus(mariadb.session);
    expect(mariadb.sent[3]).toBe('SHOW SLAVE STATUS');
    const mariadb1011 = fakeSession(statusAnswer(), 'mariadb', 101114);
    await serverStatus(mariadb1011.session);
    expect(mariadb1011.sent[3]).toBe('SHOW REPLICA STATUS');
  });

  it('names MariaDB without repeating it, and reads an unencrypted session', async () => {
    const answer = statusAnswer({ cipher: '' });
    const { session } = fakeSession(
      (sql) =>
        sql.startsWith('SELECT VERSION()')
          ? { rows: [['5.5.5-11.8.3-MariaDB-ubu2404', '151', '0', 'shop_app@%']] }
          : answer(sql),
      'mariadb',
      110803,
    );
    expect(await serverStatus(session)).toMatchObject({
      version: 'MariaDB 11.8.3',
      ssl: false,
      features: [],
    });
  });
});

describe('serverVariables', () => {
  it('reads MySQL settings with their source from performance_schema', async () => {
    const { session, sent } = fakeSession(() => ({
      rows: [
        ['max_connections', '151', 'COMPILED'],
        ['sql_mode', null, 'GLOBAL'],
      ],
    }));
    expect(await serverVariables(session, 'variables')).toEqual([
      { name: 'max_connections', value: '151', source: 'COMPILED', pendingRestart: null, description: null },
      { name: 'sql_mode', value: '', source: 'GLOBAL', pendingRestart: null, description: null },
    ]);
    expect(sent[0]).toContain('performance_schema.variables_info');
  });

  it.each([
    ['denied', { errno: 1142 }],
    ['empty', { rows: [] }],
  ])(
    'falls back to SHOW GLOBAL VARIABLES, without a source, when performance_schema is %s',
    async (_, failure) => {
      const { session, sent } = fakeSession((sql) =>
        sql === 'SHOW GLOBAL VARIABLES' ? { rows: [['max_connections', '151']] } : failure,
      );
      expect(await serverVariables(session, 'variables')).toEqual([
        { name: 'max_connections', value: '151', source: null, pendingRestart: null, description: null },
      ]);
      expect(sent[1]).toBe('SHOW GLOBAL VARIABLES');
    },
  );

  it("reads MariaDB's system variables with their origin and comment", async () => {
    const { session, sent } = fakeSession(
      () => ({ rows: [['max_connections', '151', 'COMPILE-TIME', 'The number of simultaneous clients']] }),
      'mariadb',
      110803,
    );
    expect(await serverVariables(session, 'variables')).toEqual([
      {
        name: 'max_connections',
        value: '151',
        source: 'COMPILE-TIME',
        pendingRestart: null,
        description: 'The number of simultaneous clients',
      },
    ]);
    expect(sent[0]).toContain('information_schema.SYSTEM_VARIABLES');
  });

  it.each(['mysql', 'mariadb'] as const)('reads the global status counters on %s', async (flavor) => {
    const { session, sent } = fakeSession(() => ({ rows: [['Uptime', '86400']] }), flavor);
    expect(await serverVariables(session, 'status')).toEqual([
      { name: 'Uptime', value: '86400', source: null, pendingRestart: null, description: null },
    ]);
    expect(sent).toEqual(['SHOW GLOBAL STATUS']);
  });
});

describe('the descriptors', () => {
  it.each([mysqlDescriptor, mariadbDescriptor])(
    'declare the activity features of $info.engine',
    (descriptor) => {
      expect(descriptor.info.capabilities.features).toEqual(
        expect.arrayContaining(['processList', 'locks', 'killProcess', 'serverStatus', 'serverVariables']),
      );
      expect('processList' in descriptor).toBe(true);
      expect('locks' in descriptor).toBe(true);
      expect('serverStatus' in descriptor).toBe(true);
      expect('serverVariables' in descriptor).toBe(true);
      expect('kill' in descriptor.createDialect(null)).toBe(true);
      expect(
        descriptor.capabilitiesFor({ version: '8.0.43', versionNumber: 80043, flavor: null }).features,
      ).toEqual(
        expect.arrayContaining(['processList', 'locks', 'killProcess', 'serverStatus', 'serverVariables']),
      );
    },
  );
});
