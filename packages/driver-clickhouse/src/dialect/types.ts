import { suiteError, type DataTypeSpec } from '@suite/contracts';
import { tokenize } from '@suite/sql-tools';

// Column types (WP 5.5 plan §2.13): the generic names the core and the conformance suite write become ClickHouse's;
// ClickHouse's own names pass as written, once checked to be one type expression. A nullable column is `Nullable(T)`,
// except for types ClickHouse can't wrap (arrays, maps, tuples, JSON), which hold no NULL of their own.

const GENERIC: Readonly<Record<string, string>> = {
  tinyint: 'Int8',
  smallint: 'Int16',
  int2: 'Int16',
  integer: 'Int32',
  int: 'Int32',
  int4: 'Int32',
  bigint: 'Int64',
  int8: 'Int64',
  real: 'Float32',
  float4: 'Float32',
  float: 'Float64',
  float8: 'Float64',
  double: 'Float64',
  'double precision': 'Float64',
  boolean: 'Bool',
  bool: 'Bool',
  text: 'String',
  varchar: 'String',
  char: 'String',
  'character varying': 'String',
  json: 'String',
  jsonb: 'String',
  bytea: 'String',
  blob: 'String',
  binary: 'String',
  timestamp: 'DateTime64(6)',
  timestamptz: 'DateTime64(6)',
  datetime: 'DateTime64(6)',
  date: 'Date32',
  uuid: 'UUID',
  numeric: 'Decimal(38, 10)',
  decimal: 'Decimal(38, 10)',
};

const GENERIC_WITH_ARGS = /^([a-z][a-z ]*?)\s*\(\s*(\d+)(?:\s*,\s*(\d+))?\s*\)$/;
const UNWRAPPABLE =
  /^(?:Nullable|Array|Map|Tuple|Nested|JSON|Object|Variant|Dynamic|Point|Ring|Polygon|MultiPolygon|LineString|MultiLineString|Geometry)\b/;

/** The words that start a column definition's other clauses, which a type never contains at its top level. */
const CLAUSE_WORDS = new Set([
  'DEFAULT',
  'MATERIALIZED',
  'ALIAS',
  'EPHEMERAL',
  'CODEC',
  'TTL',
  'COMMENT',
  'SETTINGS',
  'NULL',
  'NOT',
]);

const invalid = () => suiteError('INVALID_INPUT', 'That isn’t a ClickHouse column type.');

/**
 * A type the user wrote: one type expression (review of #517). At the top level only words (`INT UNSIGNED`), none of
 * them a column clause's, then at most one balanced pair of parentheses with nothing after it; no statement end and no
 * comment anywhere.
 */
function checked(type: string): string {
  if (!/^[A-Za-z]/.test(type)) throw invalid();
  let depth = 0;
  let closed = false;
  for (const token of tokenize(type, 'clickhouse')) {
    if (token.type === 'whitespace') continue;
    if (closed || token.type === 'comment' || token.type === 'other' || token.text === ';') throw invalid();
    if (token.text === '(') depth++;
    else if (token.text === ')') {
      if (--depth < 0) throw invalid();
      closed = depth === 0;
    } else if (
      depth === 0 &&
      ((token.type !== 'keyword' && token.type !== 'identifier') ||
        CLAUSE_WORDS.has(token.text.toUpperCase()))
    )
      throw invalid();
  }
  if (depth !== 0) throw invalid();
  return type;
}

function nativeOf(dataType: string): string {
  const text = dataType.trim();
  const lower = text.toLowerCase().replace(/\s+/g, ' ');
  const plain = GENERIC[lower];
  if (plain !== undefined) return plain;
  const args = GENERIC_WITH_ARGS.exec(lower);
  if (args) {
    const [, name = '', precision, scale] = args;
    if (name === 'numeric' || name === 'decimal') return `Decimal(${precision}, ${scale ?? 0})`;
    if (['varchar', 'char', 'character varying', 'binary'].includes(name)) return 'String';
    if (name === 'timestamp' || name === 'datetime') return `DateTime64(${precision})`;
  }
  return checked(text);
}

/** The ClickHouse type of a column definition. */
export function clickhouseType(dataType: string, nullable: boolean): string {
  const type = nativeOf(dataType);
  if (!nullable || UNWRAPPABLE.test(type)) return type;
  const lowCardinality = /^LowCardinality\((.*)\)$/s.exec(type);
  if (lowCardinality) {
    const inner = lowCardinality[1] ?? '';
    return inner.startsWith('Nullable(') ? type : `LowCardinality(Nullable(${inner}))`;
  }
  return `Nullable(${type})`;
}

const spec = (
  name: string,
  category: DataTypeSpec['category'],
  params: DataTypeSpec['params'] = 'none',
): DataTypeSpec => ({ name, category, params });

/** The type picker's list: the scalar types, then Nullable, LowCardinality and Array, which wrap another type. */
export const CLICKHOUSE_TYPES: readonly DataTypeSpec[] = [
  ...[
    'Int8',
    'Int16',
    'Int32',
    'Int64',
    'Int128',
    'Int256',
    'UInt8',
    'UInt16',
    'UInt32',
    'UInt64',
    'UInt128',
    'UInt256',
  ].map((name) => spec(name, 'numeric')),
  spec('Float32', 'numeric'),
  spec('Float64', 'numeric'),
  spec('BFloat16', 'numeric'),
  spec('Decimal', 'numeric', 'precisionScale'),
  spec('Bool', 'boolean'),
  spec('String', 'text'),
  spec('FixedString', 'text', 'length'),
  spec('UUID', 'uuid'),
  spec('Date', 'datetime'),
  spec('Date32', 'datetime'),
  spec('DateTime', 'datetime'),
  spec('DateTime64', 'datetime', 'precision'),
  spec('Time', 'datetime'),
  spec('Time64', 'datetime', 'precision'),
  spec('IPv4', 'network'),
  spec('IPv6', 'network'),
  spec('JSON', 'json'),
  spec('Point', 'geometry'),
  spec('Polygon', 'geometry'),
  spec('Nullable', 'other'),
  spec('LowCardinality', 'other'),
  spec('Array', 'array'),
];
