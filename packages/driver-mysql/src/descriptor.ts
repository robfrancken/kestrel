import { ftError, type DriverInfo } from '@suite/contracts';
import type { DriverDescriptor } from '@suite/driver-api';

import { mysqlCapabilitiesFor, staticCapabilities } from './capabilities';
import { connectMysql } from './connect';
import type { Flavor } from './flavor';
import { parseMysqlUrl } from './url';

// WP 0.2 stub: real `info` for MySQL and MariaDB (spec 02 §2.2, 00 §3, WP 1.2 item 1); everything else rejects
// UNSUPPORTED until WP 1.2. One package, two engine ids.

const notYet = (what: string) => ftError('UNSUPPORTED', `${what} is not implemented yet (WP 1.2)`);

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

function descriptorFor(info: DriverInfo, flavor: Flavor, name: string): DriverDescriptor {
  return {
    info,
    parseUrl: (url) => parseMysqlUrl(url, flavor),
    createDialect: () => {
      throw notYet(`The ${name} dialect`);
    },
    connect: (params, signal) => connectMysql(params, signal, flavor),
    cancel: () => Promise.reject(notYet(`Cancelling ${name} queries`)),
    capabilitiesFor: (server) => mysqlCapabilitiesFor(server, flavor),
  };
}

export const mysqlDescriptor: DriverDescriptor = descriptorFor(mysqlInfo, 'mysql', 'MySQL');
export const mariadbDescriptor: DriverDescriptor = descriptorFor(mariadbInfo, 'mariadb', 'MariaDB');
