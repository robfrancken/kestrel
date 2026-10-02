import type { DataTypeSpec } from '@freetable/contracts';

import type { MockEngine } from './engines';

// Built-in types for the type picker (schema.types), per engine.

const COMMON: DataTypeSpec[] = [
  { name: 'integer', category: 'numeric', params: 'none' },
  { name: 'bigint', category: 'numeric', params: 'none' },
  { name: 'numeric', category: 'numeric', params: 'precisionScale', aliases: ['decimal'] },
  { name: 'varchar', category: 'text', params: 'length', defaultLength: 255 },
  { name: 'text', category: 'text', params: 'none' },
  { name: 'boolean', category: 'boolean', params: 'none' },
  { name: 'date', category: 'datetime', params: 'none' },
  { name: 'time', category: 'datetime', params: 'none' },
];

export const BUILTIN_TYPES: Record<MockEngine, DataTypeSpec[]> = {
  postgres: [
    ...COMMON,
    { name: 'smallint', category: 'numeric', params: 'none', aliases: ['int2'] },
    { name: 'double precision', category: 'numeric', params: 'none', aliases: ['float8'] },
    { name: 'timestamp', category: 'datetime', params: 'none' },
    { name: 'timestamptz', category: 'datetime', params: 'none' },
    { name: 'interval', category: 'datetime', params: 'none' },
    { name: 'jsonb', category: 'json', params: 'none' },
    { name: 'json', category: 'json', params: 'none' },
    { name: 'uuid', category: 'uuid', params: 'none' },
    { name: 'bytea', category: 'binary', params: 'none' },
    { name: 'inet', category: 'network', params: 'none' },
    { name: 'point', category: 'geometry', params: 'none' },
    { name: 'text[]', category: 'array', params: 'none' },
  ],
  mysql: [
    ...COMMON,
    { name: 'tinyint', category: 'numeric', params: 'none' },
    { name: 'double', category: 'numeric', params: 'none' },
    { name: 'datetime', category: 'datetime', params: 'none' },
    { name: 'timestamp', category: 'datetime', params: 'none' },
    { name: 'json', category: 'json', params: 'none' },
    { name: 'blob', category: 'binary', params: 'none' },
    { name: 'char', category: 'text', params: 'length', defaultLength: 1 },
  ],
  mariadb: [
    ...COMMON,
    { name: 'tinyint', category: 'numeric', params: 'none' },
    { name: 'double', category: 'numeric', params: 'none' },
    { name: 'datetime', category: 'datetime', params: 'none' },
    { name: 'json', category: 'json', params: 'none' },
    { name: 'uuid', category: 'uuid', params: 'none' },
    { name: 'blob', category: 'binary', params: 'none' },
  ],
  sqlite: [
    { name: 'INTEGER', category: 'numeric', params: 'none' },
    { name: 'REAL', category: 'numeric', params: 'none' },
    { name: 'NUMERIC', category: 'numeric', params: 'none' },
    { name: 'TEXT', category: 'text', params: 'none' },
    { name: 'BLOB', category: 'binary', params: 'none' },
  ],
};
