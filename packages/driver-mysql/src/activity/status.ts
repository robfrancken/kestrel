import { suiteError, type ServerStatus } from '@suite/contracts';

import { num, queryRecords, queryText, type CatalogSession } from '../introspect/catalog';
import { bestEffort } from './best-effort';

// DriverDescriptor.serverStatus on MySQL and MariaDB (WP 5.10 plan §2.2, §2.7): four statements.
// 1. The version, the connection limit, performance_schema and the account.
// 2. The accounts granted PROCESS (K1): without it an account sees only its own threads. USER_PRIVILEGES lists every
//    account's grants to an account that may read mysql.user, so the account's own row is picked out here, not in
//    SQL, where CURRENT_USER() and GRANTEE would compare across collations. A PROCESS that comes only through a
//    MySQL 8 role isn't listed there.
// 3. Uptime, connected threads and this session's TLS cipher.
// 4. SHOW REPLICA STATUS (SHOW SLAVE STATUS before MySQL 8.0.22 and MariaDB 10.5.1): no row on a server that doesn't
//    replicate, and refused without REPLICATION CLIENT; either way the role is left out.

const SUMMARY_SQL = 'SELECT VERSION(), @@max_connections, @@performance_schema, CURRENT_USER()';

const SEE_ALL_GRANTEES_SQL =
  "SELECT GRANTEE FROM information_schema.USER_PRIVILEGES WHERE PRIVILEGE_TYPE = 'PROCESS'";

const COUNTERS_SQL =
  "SHOW SESSION STATUS WHERE Variable_name IN ('Uptime', 'Threads_connected', 'Ssl_cipher')";

/** The privilege that shows every account's threads. */
const SEE_ALL = 'PROCESS';

/** The first version with SHOW REPLICA STATUS. */
const REPLICA_STATUS_SINCE = { mysql: 80022, mariadb: 100501 };

/** `user@host` from CURRENT_USER() as USER_PRIVILEGES.GRANTEE writes it: 'user'@'host'. */
function granteeOf(account: string): string {
  const at = account.lastIndexOf('@');
  return `'${account.slice(0, at)}'@'${account.slice(at + 1)}'`;
}

async function replicaOf(session: CatalogSession): Promise<ServerStatus['replica']> {
  const { flavor, versionNumber } = session.server;
  const since = REPLICA_STATUS_SINCE[flavor === 'mariadb' ? 'mariadb' : 'mysql'];
  const sql = (versionNumber ?? 0) >= since ? 'SHOW REPLICA STATUS' : 'SHOW SLAVE STATUS';
  const [channel] = await bestEffort(() => queryRecords(session, sql), []);
  if (!channel) return null;
  const lag = num(channel.Seconds_Behind_Source ?? channel.Seconds_Behind_Master);
  return { role: 'replica', lagSeconds: lag === null ? null : Math.max(0, lag) };
}

/** The server's version as it names itself: MariaDB's carries its name, and older proxies' 5.5.5- prefix. */
function versionLabel(version: string, flavor: string | null): string {
  if (flavor !== 'mariadb') return `MySQL ${version}`;
  return `MariaDB ${version.replace(/^5\.5\.5-/, '').replace(/-MariaDB.*$/i, '')}`;
}

export async function serverStatus(session: CatalogSession): Promise<ServerStatus> {
  const [summary] = await queryText(session, SUMMARY_SQL);
  if (!summary) throw suiteError('INTERNAL', 'The server answered the status query without a row');
  const [version, max, performanceSchema, account] = summary;
  const grantees = (await queryText(session, SEE_ALL_GRANTEES_SQL)).map(([grantee]) => grantee);
  const counters = new Map(
    (await queryText(session, COUNTERS_SQL)).map(([name, value]) => [name ?? '', value ?? null]),
  );
  const cipher = counters.get('Ssl_cipher');
  const seesAll = grantees.includes(granteeOf(account ?? ''));
  return {
    version: versionLabel(version ?? '', session.server.flavor),
    uptimeSeconds: num(counters.get('Uptime')),
    connections: { current: num(counters.get('Threads_connected')) ?? 0, max: num(max) },
    replica: await replicaOf(session),
    ssl: cipher === undefined || cipher === null ? null : cipher !== '',
    features: performanceSchema === '1' ? ['performance_schema'] : [],
    limitedBy: seesAll ? null : SEE_ALL,
  };
}
