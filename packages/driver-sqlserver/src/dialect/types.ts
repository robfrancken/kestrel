import type { DataTypeSpec } from '@suite/contracts';

// Dialect.typeCatalog for T-SQL (WP 5.3 plan §2.9): SQL Server's built-in types for the type picker.

const t = (
  name: string,
  category: DataTypeSpec['category'],
  params: DataTypeSpec['params'] = 'none',
  extra: Partial<DataTypeSpec> = {},
): DataTypeSpec => ({ name, category, params, ...extra });

export const SQLSERVER_TYPES: readonly DataTypeSpec[] = [
  t('tinyint', 'numeric'),
  t('smallint', 'numeric'),
  t('int', 'numeric', 'none', { aliases: ['integer'] }),
  t('bigint', 'numeric'),
  t('decimal', 'numeric', 'precisionScale', { aliases: ['dec', 'numeric'] }),
  t('money', 'numeric'),
  t('smallmoney', 'numeric'),
  t('real', 'numeric'),
  t('float', 'numeric', 'precision', { aliases: ['double precision'] }),
  t('bit', 'boolean'),
  t('nvarchar', 'text', 'length', { defaultLength: 255, aliases: ['national character varying'] }),
  t('nchar', 'text', 'length', { defaultLength: 10 }),
  t('varchar', 'text', 'length', { defaultLength: 255 }),
  t('char', 'text', 'length', { defaultLength: 10 }),
  t('nvarchar(max)', 'text'),
  t('varchar(max)', 'text'),
  t('date', 'datetime'),
  t('time', 'datetime', 'precision'),
  t('datetime2', 'datetime', 'precision'),
  t('datetimeoffset', 'datetime', 'precision'),
  t('datetime', 'datetime'),
  t('smalldatetime', 'datetime'),
  t('uniqueidentifier', 'uuid'),
  t('varbinary', 'binary', 'length', { defaultLength: 255 }),
  t('binary', 'binary', 'length', { defaultLength: 16 }),
  t('varbinary(max)', 'binary'),
  t('rowversion', 'binary', 'none', { aliases: ['timestamp'] }),
  t('xml', 'other'),
  t('sql_variant', 'other'),
  t('hierarchyid', 'other'),
  t('geography', 'geometry'),
  t('geometry', 'geometry'),
];
