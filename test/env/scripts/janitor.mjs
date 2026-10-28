#!/usr/bin/env node
// Drops test databases left behind for more than 24 hours (spec 04 §2.4). Never touches any other database.
import { pathToFileURL } from 'node:url';

import { compose } from '../src/compose.js';
import { ALL_DATABASES, COCKROACH_SERVER, testCredentials } from '../src/environment.js';
import { isExpiredTestDatabase } from '../src/names.js';

/** The CockroachDB node (WP 5.6), signed in as root with its client certificate. */
const COCKROACH = { service: COCKROACH_SERVER.service, engine: 'cockroachdb' };

/**
 * Runs one SQL statement inside a database container and captures its output.
 * @param {{ service: string, engine: string }} db
 * @param {string} sql
 */
function runSql(db, sql) {
  if (db.engine === 'cockroachdb') {
    const client = ['/cockroach/cockroach', 'sql', '--certs-dir=/cockroach/certs', '--host=127.0.0.1'];
    return compose(['exec', '-T', db.service, ...client, '--format=tsv', '-e', sql], { quiet: true });
  }
  if (db.engine === 'postgres') {
    return compose(['exec', '-T', db.service, 'psql', '-U', 'postgres', '-d', 'postgres', '-At', '-c', sql], {
      quiet: true,
    });
  }
  const client = db.engine === 'mariadb' ? 'mariadb' : 'mysql';
  const password = `MYSQL_PWD=${testCredentials().mysqlPassword}`;
  return compose(['exec', '-T', '-e', password, db.service, client, '-uroot', '-N', '-e', sql], {
    quiet: true,
  });
}

/** @param {Date} [now] */
export function runJanitor(now = new Date()) {
  let dropped = 0;
  for (const db of [...ALL_DATABASES, COCKROACH]) {
    const listSql =
      db.engine === 'postgres' || db.engine === 'cockroachdb'
        ? "select datname from pg_database where datname like 'suite\\_%'"
        : "show databases like 'suite\\\\_%'";
    const listing = runSql(db, listSql);
    if (listing.status !== 0) {
      console.warn(`Skipping ${db.service}: could not list its databases.`);
      continue;
    }
    const expired = listing.stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((name) => isExpiredTestDatabase(name, now));
    for (const name of expired) {
      // `name` matched the strict test-database pattern, so it is safe to quote directly.
      const dropSql =
        db.engine === 'postgres'
          ? `drop database if exists "${name}" with (force)`
          : db.engine === 'cockroachdb'
            ? `drop database if exists "${name}" cascade`
            : `drop database if exists \`${name}\``;
      if (runSql(db, dropSql).status === 0) {
        dropped += 1;
        console.log(`Dropped ${db.service}/${name}.`);
      } else {
        console.warn(`Could not drop ${db.service}/${name}.`);
      }
    }
  }
  console.log(dropped === 0 ? 'No expired test databases.' : `Dropped ${dropped} expired test database(s).`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) runJanitor();
