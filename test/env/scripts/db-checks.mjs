import mysql from 'mysql2/promise';
import pg from 'pg';

import { testCredentials } from '../src/environment.js';

const credentials = testCredentials();

/**
 * Connects and runs `select 1`.
 * @param {{ engine: string, host: string, port: number }} db
 * @param {{ ssl?: { ca: string, servername: string } }} [options]
 */
export async function selectOne(db, { ssl } = {}) {
  if (db.engine === 'postgres') {
    const client = new pg.Client({
      host: db.host,
      port: db.port,
      user: 'postgres',
      password: credentials.pgPassword,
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
    password: credentials.mysqlPassword,
    ssl,
    connectTimeout: 15_000,
  });
  try {
    const [rows] = await connection.query('select 1 as one');
    if (!Array.isArray(rows) || rows[0]?.one !== 1) throw new Error('select 1 returned an unexpected result');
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
