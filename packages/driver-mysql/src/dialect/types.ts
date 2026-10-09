import type { DataTypeSpec } from '@suite/contracts';

import type { Flavor } from '../flavor';

// The built-in types for the type picker (WP 1.2 item 10). MariaDB adds INET4, INET6 and UUID (10.7+) and treats
// JSON as an alias of LONGTEXT with a json_valid check.

const COMMON: DataTypeSpec[] = [
  { name: 'tinyint', category: 'numeric', params: 'none' },
  { name: 'smallint', category: 'numeric', params: 'none' },
  { name: 'mediumint', category: 'numeric', params: 'none' },
  { name: 'int', category: 'numeric', params: 'none', aliases: ['integer'] },
  { name: 'bigint', category: 'numeric', params: 'none' },
  { name: 'decimal', category: 'numeric', params: 'precisionScale', aliases: ['numeric', 'dec', 'fixed'] },
  { name: 'float', category: 'numeric', params: 'none' },
  { name: 'double', category: 'numeric', params: 'none', aliases: ['real', 'double precision'] },
  { name: 'bit', category: 'numeric', params: 'length', defaultLength: 1 },
  { name: 'boolean', category: 'boolean', params: 'none', aliases: ['bool'] },
  { name: 'char', category: 'text', params: 'length', defaultLength: 1 },
  { name: 'varchar', category: 'text', params: 'length', defaultLength: 255 },
  { name: 'tinytext', category: 'text', params: 'none' },
  { name: 'text', category: 'text', params: 'none' },
  { name: 'mediumtext', category: 'text', params: 'none' },
  { name: 'longtext', category: 'text', params: 'none' },
  { name: 'binary', category: 'binary', params: 'length', defaultLength: 1 },
  { name: 'varbinary', category: 'binary', params: 'length', defaultLength: 255 },
  { name: 'tinyblob', category: 'binary', params: 'none' },
  { name: 'blob', category: 'binary', params: 'none' },
  { name: 'mediumblob', category: 'binary', params: 'none' },
  { name: 'longblob', category: 'binary', params: 'none' },
  { name: 'json', category: 'json', params: 'none' },
  { name: 'date', category: 'datetime', params: 'none' },
  { name: 'time', category: 'datetime', params: 'precision' },
  { name: 'datetime', category: 'datetime', params: 'precision' },
  { name: 'timestamp', category: 'datetime', params: 'precision' },
  { name: 'year', category: 'datetime', params: 'none' },
  { name: 'enum', category: 'enum', params: 'none' },
  { name: 'set', category: 'enum', params: 'none' },
  { name: 'geometry', category: 'geometry', params: 'none' },
  { name: 'point', category: 'geometry', params: 'none' },
  { name: 'linestring', category: 'geometry', params: 'none' },
  { name: 'polygon', category: 'geometry', params: 'none' },
  { name: 'multipoint', category: 'geometry', params: 'none' },
  { name: 'multilinestring', category: 'geometry', params: 'none' },
  { name: 'multipolygon', category: 'geometry', params: 'none' },
  { name: 'geometrycollection', category: 'geometry', params: 'none' },
];

const MARIADB: DataTypeSpec[] = [
  { name: 'inet4', category: 'network', params: 'none' },
  { name: 'inet6', category: 'network', params: 'none' },
  { name: 'uuid', category: 'uuid', params: 'none' },
];

export const typeCatalog = (flavor: Flavor): DataTypeSpec[] =>
  (flavor === 'mariadb' ? [...COMMON, ...MARIADB] : COMMON).map((t) => ({ ...t }));
