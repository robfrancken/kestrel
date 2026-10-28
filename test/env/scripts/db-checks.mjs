import mysql from 'mysql2/promise';
import pg from 'pg';
import tedious from 'tedious';

import { testCredentials } from '../src/environment.js';

/**
 * Runs one T-SQL batch as `sa` through tedious and returns its rows, each an array of values. The password goes only
 * into tedious's options, never onto a command line as `sqlcmd -P` would put it.
 * @param {{ host: string, port: number }} db
 * @param {string} sql
 * @param {{ ssl?: { ca: string, servername: string } }} [options] without `ssl`, no TLS
 * @returns {Promise<unknown[][]>}
 */
export function sqlserverRows(db, sql, { ssl } = {}) {
  return new Promise((resolve, reject) => {
    const connection = new tedious.Connection({
      server: db.host,
      authentication: {
        type: 'default',
        options: { userName: 'sa', password: testCredentials().mssqlPassword },
      },
      options: {
        port: db.port,
        database: 'master',
        encrypt: ssl !== undefined,
        trustServerCertificate: false,
        ...(ssl ? { serverName: ssl.servername, cryptoCredentialsDetails: { ca: ssl.ca } } : {}),
        connectTimeout: 15_000,
        requestTimeout: 30_000,
      },
    });
    // A socket that fails after the login: without a listener, tedious's error event would end the process.
    connection.on('error', reject);
    connection.connect((error) => {
      if (error) {
        connection.close();
        reject(error);
        return;
      }
      /** @type {unknown[][]} */
      const rows = [];
      const request = new tedious.Request(sql, (failure) => {
        connection.close();
        if (failure) reject(failure);
        else resolve(rows);
      });
      request.on('row', (columns) =>
        rows.push(columns.map((/** @type {{ value: unknown }} */ c) => c.value)),
      );
      connection.execSqlBatch(request);
    });
  });
}

/**
 * Connects and runs `select 1`.
 * @param {{ engine: string, host: string, port: number }} db
 * @param {{ ssl?: { ca: string, servername: string } }} [options]
 */
export async function selectOne(db, { ssl } = {}) {
  if (db.engine === 'sqlserver') {
    const rows = await sqlserverRows(db, 'select 1 as one', { ssl });
    if (rows[0]?.[0] !== 1) throw new Error('select 1 returned an unexpected result');
    return;
  }
  if (db.engine === 'postgres') {
    const client = new pg.Client({
      host: db.host,
      port: db.port,
      user: 'postgres',
      password: testCredentials().pgPassword,
      database: 'postgres',
      ssl,
      connectionTimeoutMillis: 15_000,
    });
    await client.connect();
    try {
      const result = await client.query('select 1 as one');
      if (result.rows[0]?.one !== 1) throw new Error('select 1 returned an unexpected result');
    } finally {
      await client.end();
    }
    return;
  }
  const connection = await mysql.createConnection({
    host: db.host,
    port: db.port,
    user: 'root',
    password: testCredentials().mysqlPassword,
    ssl,
    connectTimeout: 15_000,
  });
  try {
    const [rows] = await connection.query('select 1 as one');
    const first = Array.isArray(rows) ? /** @type {{ one?: unknown } | undefined} */ (rows[0]) : undefined;
    if (first?.one !== 1) throw new Error('select 1 returned an unexpected result');
  } finally {
    await connection.end();
  }
}

/** @param {() => Promise<unknown>} attempt */
export async function expectFailure(attempt) {
  try {
    await attempt();
  } catch {
    return;
  }
  throw new Error('expected the connection to be refused, but it succeeded');
}
