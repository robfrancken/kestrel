#!/usr/bin/env node
// Drops test databases left behind for more than 24 hours (spec 04 §2.4). Never touches any other database.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

import { compose } from '../src/compose.js';
import {
  ALL_DATABASES,
  CLICKHOUSE_SERVER,
  clickhouseQuery,
  COCKROACH_SERVER,
  testCaFile,
  testCredentials,
} from '../src/environment.js';
import { isExpiredTestDatabase } from '../src/names.js';
import { sqlserverRows } from './db-checks.mjs';

/** The CockroachDB node (WP 5.6), which its own client inside the container signs in to as root, with its certificate. */
const COCKROACH = { ...COCKROACH_SERVER, engine: /** @type {const} */ ('cockroachdb') };
/** The ClickHouse server (WP 5.5), which the janitor reaches over HTTP with Basic auth. */
const CLICKHOUSE = { ...CLICKHOUSE_SERVER, engine: /** @type {const} */ ('clickhouse') };

/**
 * Runs one SQL statement on a database server and returns its output, one line per row, or null when it failed.
 * Postgres, MySQL and CockroachDB run their own client inside the container; SQL Server goes through tedious from the
 * host, over TLS checked with the test CA, since `sqlcmd -P` would put the password on a command line; ClickHouse
 * takes the statement over its HTTP interface, with the password in a Basic auth header.
 * @param {{ service: string, engine: string, host: string, port: number }} db
 * @param {string} sql
 * @returns {Promise<string[] | null>}
 */
async function runSql(db, sql) {
  if (db.engine === 'sqlserver') {
    try {
      const ca = readFileSync(testCaFile(), 'utf8');
      const rows = await sqlserverRows(db, sql, { ssl: { ca, servername: 'localhost' } });
      return rows.map((row) => String(row[0]));
    } catch {
      return null;
    }
  }
  if (db.engine === 'clickhouse') {
    try {
      return (await clickhouseQuery(sql)).split('\n');
    } catch {
      return null;
    }
  }
  let result;
  if (db.engine === 'cockroachdb') {
    const client = ['/cockroach/cockroach', 'sql', '--certs-dir=/cockroach/certs', '--host=127.0.0.1'];
    result = compose(['exec', '-T', db.service, ...client, '--format=tsv', '-e', sql], { quiet: true });
  } else if (db.engine === 'postgres') {
    result = compose(
      ['exec', '-T', db.service, 'psql', '-U', 'postgres', '-d', 'postgres', '-At', '-c', sql],
      {
        quiet: true,
      },
    );
  } else {
    const client = db.engine === 'mariadb' ? 'mariadb' : 'mysql';
    const password = `MYSQL_PWD=${testCredentials().mysqlPassword}`;
    result = compose(['exec', '-T', '-e', password, db.service, client, '-uroot', '-N', '-e', sql], {
      quiet: true,
    });
  }
  return result.status === 0 ? result.stdout.split(/\r?\n/) : null;
}

/** Each engine's listing of the databases whose names could be test databases'. */
const LIST_SQL = {
  postgres: "select datname from pg_database where datname like 'suite\\_%'",
  cockroachdb: "select datname from pg_database where datname like 'suite\\_%'",
  mysql: "show databases like 'suite\\\\_%'",
  mariadb: "show databases like 'suite\\\\_%'",
  sqlserver: "SELECT name FROM sys.databases WHERE name LIKE 'suite[_]%'",
  clickhouse: "SELECT name FROM system.databases WHERE startsWith(name, 'suite_')",
};

/**
 * Drops one test database, closing the sessions still in it. `name` matched the strict test-database pattern, so it
 * is safe to quote directly.
 * @param {string} engine
 * @param {string} name
 */
function dropSql(engine, name) {
  if (engine === 'postgres') return `drop database if exists "${name}" with (force)`;
  if (engine === 'cockroachdb') return `drop database if exists "${name}" cascade`;
  if (engine === 'sqlserver')
    return `IF DB_ID(N'${name}') IS NOT NULL BEGIN ALTER DATABASE [${name}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE [${name}]; END`;
  return `drop database if exists \`${name}\``;
}

/** @param {Date} [now] */
export async function runJanitor(now = new Date()) {
  let dropped = 0;
  for (const db of [...ALL_DATABASES, COCKROACH, CLICKHOUSE]) {
    const listing = await runSql(db, LIST_SQL[db.engine]);
    if (listing === null) {
      console.warn(`Skipping ${db.service}: could not list its databases.`);
      continue;
    }
    const expired = listing.map((line) => line.trim()).filter((name) => isExpiredTestDatabase(name, now));
    for (const name of expired) {
      if ((await runSql(db, dropSql(db.engine, name))) !== null) {
        dropped += 1;
        console.log(`Dropped ${db.service}/${name}.`);
      } else {
        console.warn(`Could not drop ${db.service}/${name}.`);
      }
    }
  }
  console.log(dropped === 0 ? 'No expired test databases.' : `Dropped ${dropped} expired test database(s).`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await runJanitor();
