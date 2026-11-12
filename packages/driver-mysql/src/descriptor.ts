import type { DriverInfo } from '@suite/contracts';
import type { DriverDescriptor } from '@suite/driver-api';

import { locksMysql, processListMysql, serverStatusMysql, serverVariablesMysql } from './activity';
import { cancelMysql } from './cancel';
import { mysqlCapabilitiesFor, staticCapabilities } from './capabilities';
import { connectMysql } from './connect';
import { createMysqlDialect } from './dialect';
import { explainMysql } from './explain';
import { flavorOf, type Flavor } from './flavor';
import type { MysqlServerInfo } from './connect';
import { currentAccountMysql, principalsMysql, privilegesMysql } from './security';
import { parseMysqlUrl } from './url';

// The MySQL and MariaDB descriptors (spec 02 §7.1, WP 1.2 item 1): one package, two engine ids. The dialect is
// built from the session's server facts: flavour, version and NO_BACKSLASH_ESCAPES as the session last read them.

const fields: DriverInfo['fields'] = [
  { key: 'host', label: 'Host', kind: 'text', required: true, group: 'main', placeholder: 'localhost' },
  { key: 'port', label: 'Port', kind: 'number', required: true, group: 'main', defaultValue: 3306 },
  { key: 'database', label: 'Database', kind: 'text', required: false, group: 'main' },
  { key: 'user', label: 'User', kind: 'text', required: true, group: 'main' },
  { key: 'password', label: 'Password', kind: 'password', required: false, group: 'main' },
  {
    key: 'socketPath',
    label: 'Socket path',
    kind: 'file',
    required: false,
    group: 'advanced',
    fileMode: 'open',
    help: 'Connect through a local Unix socket instead of host and port.',
  },
  {
    key: 'options.charset',
    label: 'Character set',
    kind: 'text',
    required: false,
    group: 'advanced',
    defaultValue: 'utf8mb4',
  },
  {
    key: 'options.allowPublicKeyRetrieval',
    label: 'Allow public key retrieval',
    kind: 'boolean',
    required: false,
    group: 'advanced',
    defaultValue: false,
    help: 'Needed for caching_sha2_password logins without TLS.',
  },
];

export const mysqlInfo: DriverInfo = {
  engine: 'mysql',
  displayName: 'MySQL',
  icon: 'mysql',
  defaultPort: 3306,
  fields,
  capabilities: staticCapabilities('mysql', 'none'),
  urlSchemes: ['mysql'],
  fileExtensions: [],
};

export const mariadbInfo: DriverInfo = {
  engine: 'mariadb',
  displayName: 'MariaDB',
  icon: 'mariadb',
  defaultPort: 3306,
  fields,
  capabilities: staticCapabilities('mariadb', 'insertDelete'),
  urlSchemes: ['mariadb'],
  fileExtensions: [],
};

function descriptorFor(info: DriverInfo, flavor: Flavor): DriverDescriptor {
  return {
    info,
    parseUrl: (url) => parseMysqlUrl(url, flavor),
    createDialect: (server) =>
      createMysqlDialect({
        flavor: flavorOf(server, flavor),
        version: server?.versionNumber ?? null,
        // No server facts: the SQL is for no session in particular, so it is written for every sql_mode (ROB-100).
        noBackslashEscapes:
          server === null
            ? null
            : /\bNO_BACKSLASH_ESCAPES\b/i.test((server as { sqlMode?: string }).sqlMode ?? ''),
        managed: server?.managed ?? null,
        partialRevokes: (server as Partial<MysqlServerInfo> | null)?.partialRevokes ?? null,
        noAutoCreateUser:
          server === null
            ? null
            : /\bNO_AUTO_CREATE_USER\b/i.test((server as { sqlMode?: string }).sqlMode ?? ''),
      }),
    connect: (params, signal) => connectMysql(params, signal, flavor),
    cancel: cancelMysql,
    capabilitiesFor: (server) => mysqlCapabilitiesFor(server, flavor),
    processList: processListMysql,
    locks: locksMysql,
    serverStatus: serverStatusMysql,
    serverVariables: serverVariablesMysql,
    principals: principalsMysql,
    currentAccount: currentAccountMysql,
    privileges: privilegesMysql,
    explainPlan: explainMysql,
  };
}

export const mysqlDescriptor: DriverDescriptor = descriptorFor(mysqlInfo, 'mysql');
export const mariadbDescriptor: DriverDescriptor = descriptorFor(mariadbInfo, 'mariadb');
