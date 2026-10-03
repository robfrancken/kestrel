import { ftError, type DriverCapabilities, type DriverInfo } from '@freetable/contracts';
import type { DriverDescriptor } from '@freetable/driver-api';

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

const capabilities = (flavor: 'mysql' | 'mariadb'): DriverCapabilities => ({
  schemas: false,
  multipleDatabases: true,
  databaseSwitchInSession: true,
  transactionalDdl: false,
  returning: flavor === 'mariadb' ? 'insertDelete' : 'none',
  cancel: true,
  explain: true,
  columnReorder: true,
  objectKinds:
    flavor === 'mariadb'
      ? ['database', 'table', 'view', 'function', 'procedure', 'trigger', 'sequence', 'index']
      : ['database', 'table', 'view', 'function', 'procedure', 'trigger', 'index'],
  backup:
    flavor === 'mariadb'
      ? { kind: 'external', dump: ['mariadb-dump', 'mysqldump'], restore: ['mariadb', 'mysql'] }
      : { kind: 'external', dump: ['mysqldump'], restore: ['mysql'] },
  identifierMaxLength: 64,
});

export const mysqlInfo: DriverInfo = {
  engine: 'mysql',
  displayName: 'MySQL',
  icon: 'mysql',
  defaultPort: 3306,
  fields,
  capabilities: capabilities('mysql'),
  urlSchemes: ['mysql'],
  fileExtensions: [],
};

export const mariadbInfo: DriverInfo = {
  engine: 'mariadb',
  displayName: 'MariaDB',
  icon: 'mariadb',
  defaultPort: 3306,
  fields,
  capabilities: capabilities('mariadb'),
  urlSchemes: ['mariadb'],
  fileExtensions: [],
};

function stub(info: DriverInfo, name: string): DriverDescriptor {
  return {
    info,
    parseUrl: () => {
      throw notYet(`Reading ${name} URLs`);
    },
    createDialect: () => {
      throw notYet(`The ${name} dialect`);
    },
    connect: () => Promise.reject(notYet(`Connecting to ${name}`)),
    cancel: () => Promise.reject(notYet(`Cancelling ${name} queries`)),
    capabilitiesFor: () => {
      throw notYet(`${name} server capabilities`);
    },
  };
}

export const mysqlDescriptor: DriverDescriptor = stub(mysqlInfo, 'MySQL');
export const mariadbDescriptor: DriverDescriptor = stub(mariadbInfo, 'MariaDB');
