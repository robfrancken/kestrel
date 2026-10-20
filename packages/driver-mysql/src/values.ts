import type { CellKind, CellValue } from '@suite/contracts';

// Value mapping (WP 1.2 item 4, spec 02 §7.3 value rules). mysql2 hands every cell over as raw text-protocol bytes
// (type-cast.ts); this module turns them into CellValues from the column's metadata, so nothing is parsed lossily
// and no date is shifted.

/** The parts of a mysql2 column definition the mapping needs. */
export interface FieldInfo {
  columnType: number;
  characterSet: number;
  flags: number;
  columnLength: number;
  /** mysql2's encoding name for the column's character set, e.g. 'utf8', 'latin1', 'binary'. */
  encoding?: string;
  /** MariaDB extended metadata (10.5+), e.g. 'json'. */
  extendedFormat?: string;
  /** MariaDB extended metadata (10.5+), e.g. 'uuid', 'inet6'. */
  extendedTypeName?: string;
}

const T = {
  DECIMAL: 0,
  TINY: 1,
  SHORT: 2,
  LONG: 3,
  FLOAT: 4,
  DOUBLE: 5,
  NULL: 6,
  TIMESTAMP: 7,
  LONGLONG: 8,
  INT24: 9,
  DATE: 10,
  TIME: 11,
  DATETIME: 12,
  YEAR: 13,
  NEWDATE: 14,
  VARCHAR: 15,
  BIT: 16,
  TIMESTAMP2: 17,
  DATETIME2: 18,
  TIME2: 19,
  VECTOR: 242,
  JSON: 245,
  NEWDECIMAL: 246,
  ENUM: 247,
  SET: 248,
  TINY_BLOB: 249,
  MEDIUM_BLOB: 250,
  LONG_BLOB: 251,
  BLOB: 252,
  VAR_STRING: 253,
  STRING: 254,
  GEOMETRY: 255,
} as const;

const FLAG = { UNSIGNED: 32, ENUM: 256, SET: 2048 } as const;
/** The `binary` character set: BLOB/BINARY/VARBINARY rather than TEXT/CHAR/VARCHAR. */
export const BINARY_CHARSET = 63;

const STRING_TYPES = new Set<number>([
  T.VARCHAR,
  T.VAR_STRING,
  T.STRING,
  T.TINY_BLOB,
  T.MEDIUM_BLOB,
  T.LONG_BLOB,
  T.BLOB,
  T.ENUM,
  T.SET,
]);
const BLOB_TYPES = new Set<number>([T.TINY_BLOB, T.MEDIUM_BLOB, T.LONG_BLOB, T.BLOB]);
const INTEGER_TYPES = new Set<number>([T.TINY, T.SHORT, T.LONG, T.INT24]);
const TIMESTAMP_TYPES = new Set<number>([T.DATETIME, T.DATETIME2, T.TIMESTAMP, T.TIMESTAMP2]);

/** WHATWG labels for mysql2's encoding names where they differ; the rest are valid labels already. */
const DECODER_LABELS: Record<string, string> = {
  latin1: 'windows-1252',
  latin2: 'iso-8859-2',
  latin5: 'windows-1254',
  latin7: 'iso-8859-13',
  sjis: 'shift_jis',
  cp932: 'shift_jis',
  eucjp: 'euc-jp',
  eucjpms: 'euc-jp',
  euckr: 'euc-kr',
  koi8r: 'koi8-r',
  koi8u: 'koi8-u',
  cp1250: 'windows-1250',
  cp1251: 'windows-1251',
  cp1256: 'windows-1256',
  cp1257: 'windows-1257',
  greek: 'iso-8859-7',
  hebrew: 'iso-8859-8',
  tis620: 'windows-874',
  cp866: 'ibm866',
  macroman: 'macintosh',
  utf16: 'utf-16be',
  'utf16-le': 'utf-16le',
};
const decoders = new Map<string, TextDecoder>();

function decode(raw: Buffer, encoding: string | undefined): string {
  if (!encoding || encoding === 'utf8' || encoding === 'binary') return raw.toString('utf8');
  let decoder = decoders.get(encoding);
  if (!decoder) {
    try {
      decoder = new TextDecoder(DECODER_LABELS[encoding] ?? encoding);
    } catch {
      decoder = new TextDecoder('utf-8');
    }
    decoders.set(encoding, decoder);
  }
  return decoder.decode(raw);
}

const isJson = (f: FieldInfo) => f.columnType === T.JSON || f.extendedFormat === 'json';
const isBinaryString = (f: FieldInfo) => STRING_TYPES.has(f.columnType) && f.characterSet === BINARY_CHARSET;
const isEnum = (f: FieldInfo) =>
  f.columnType === T.ENUM || f.columnType === T.SET || (f.flags & (FLAG.ENUM | FLAG.SET)) !== 0;

/** Every byte, as `bytes`: the core's result store keeps it for results.cell and shows the grid a preview. */
export function binaryValue(raw: Buffer): CellValue {
  return { $t: 'bytes', base64: raw.toString('base64') };
}

function integerValue(text: string): CellValue {
  const n = Number(text);
  return Number.isSafeInteger(n) ? n : { $t: 'bigint', v: text };
}

export function toCellValue(raw: Buffer | null, field: FieldInfo): CellValue {
  if (raw === null) return null;
  const type = field.columnType;
  if (isJson(field)) return { $t: 'json', v: raw.toString('utf8') };
  if (INTEGER_TYPES.has(type)) return Number(raw.toString('latin1'));
  if (type === T.LONGLONG) return integerValue(raw.toString('latin1'));
  if (type === T.DECIMAL || type === T.NEWDECIMAL) return { $t: 'decimal', v: raw.toString('latin1') };
  if (type === T.FLOAT || type === T.DOUBLE) return Number(raw.toString('latin1'));
  if (type === T.DATE || type === T.NEWDATE || type === T.YEAR)
    return { $t: 'date', v: raw.toString('latin1') };
  if (type === T.TIME || type === T.TIME2) return { $t: 'time', v: raw.toString('latin1') };
  if (TIMESTAMP_TYPES.has(type)) return { $t: 'timestamp', v: raw.toString('latin1'), tz: false };
  if (type === T.BIT) return field.columnLength === 1 ? raw.some((byte) => byte !== 0) : binaryValue(raw);
  if (type === T.GEOMETRY) return { $t: 'other', v: raw.toString('hex'), typeName: 'GEOMETRY' };
  if (type === T.VECTOR) return { $t: 'other', v: raw.toString('hex'), typeName: 'VECTOR' };
  if (type === T.NULL) return null;
  if (isBinaryString(field)) return binaryValue(raw);
  return decode(raw, field.encoding);
}

export function cellKind(field: FieldInfo): CellKind {
  const type = field.columnType;
  if (isJson(field)) return 'json';
  if (INTEGER_TYPES.has(type) || type === T.FLOAT || type === T.DOUBLE) return 'number';
  if (type === T.LONGLONG) return 'bigint';
  if (type === T.DECIMAL || type === T.NEWDECIMAL) return 'decimal';
  if (type === T.DATE || type === T.NEWDATE || type === T.YEAR) return 'date';
  if (type === T.TIME || type === T.TIME2) return 'time';
  if (TIMESTAMP_TYPES.has(type)) return 'timestamp';
  if (type === T.BIT) return field.columnLength === 1 ? 'boolean' : 'binary';
  if (field.extendedTypeName === 'uuid') return 'uuid';
  if (isEnum(field)) return 'enum';
  if (STRING_TYPES.has(type)) return field.characterSet === BINARY_CHARSET ? 'binary' : 'text';
  return 'other';
}

const INTEGER_NAMES: Record<number, string> = {
  [T.TINY]: 'TINYINT',
  [T.SHORT]: 'SMALLINT',
  [T.INT24]: 'MEDIUMINT',
  [T.LONG]: 'INT',
  [T.LONGLONG]: 'BIGINT',
};
const OTHER_NAMES: Record<number, string> = {
  [T.DECIMAL]: 'DECIMAL',
  [T.NEWDECIMAL]: 'DECIMAL',
  [T.FLOAT]: 'FLOAT',
  [T.DOUBLE]: 'DOUBLE',
  [T.NULL]: 'NULL',
  [T.TIMESTAMP]: 'TIMESTAMP',
  [T.TIMESTAMP2]: 'TIMESTAMP',
  [T.DATE]: 'DATE',
  [T.NEWDATE]: 'DATE',
  [T.TIME]: 'TIME',
  [T.TIME2]: 'TIME',
  [T.DATETIME]: 'DATETIME',
  [T.DATETIME2]: 'DATETIME',
  [T.YEAR]: 'YEAR',
  [T.BIT]: 'BIT',
  [T.VECTOR]: 'VECTOR',
  [T.JSON]: 'JSON',
  [T.ENUM]: 'ENUM',
  [T.SET]: 'SET',
  [T.GEOMETRY]: 'GEOMETRY',
};

/** The database type name for ColumnMeta.typeName, e.g. 'INT UNSIGNED', 'VARCHAR', 'BLOB'. */
export function typeNameOf(field: FieldInfo): string {
  const type = field.columnType;
  if (field.extendedTypeName) return field.extendedTypeName.toUpperCase();
  if (isJson(field)) return 'JSON';
  const integer = INTEGER_NAMES[type];
  if (integer) return (field.flags & FLAG.UNSIGNED) !== 0 ? `${integer} UNSIGNED` : integer;
  if (field.flags & FLAG.ENUM) return 'ENUM';
  if (field.flags & FLAG.SET) return 'SET';
  const binary = field.characterSet === BINARY_CHARSET;
  if (BLOB_TYPES.has(type)) return binary ? 'BLOB' : 'TEXT';
  if (type === T.VARCHAR || type === T.VAR_STRING) return binary ? 'VARBINARY' : 'VARCHAR';
  if (type === T.STRING) return binary ? 'BINARY' : 'CHAR';
  return OTHER_NAMES[type] ?? `TYPE ${type}`;
}
