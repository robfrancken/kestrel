import { suiteError, type CellValue, type ColumnDef, type EditValue } from '@suite/contracts';

// Literals (spec 02 §7.5, WP 1.3 item 8): `''` doubling (SQLite strings have no backslash escapes), `X'…'` blobs,
// 1/0 booleans. NUL can't sit inside a quoted literal, so text with NUL is joined with char(0).

const quoteText = (text: string): string => `'${text.replaceAll("'", "''")}'`;

function textLiteral(text: string): string {
  if (!text.includes('\u0000')) return quoteText(text);
  return `(${text.split('\u0000').map(quoteText).join(' || char(0) || ')})`;
}

function numberLiteral(value: number): string {
  if (Number.isFinite(value)) return String(value);
  // Out-of-range reals are how SQLite spells infinity.
  if (value === Number.POSITIVE_INFINITY) return '9e999';
  if (value === Number.NEGATIVE_INFINITY) return '-9e999';
  throw suiteError('INVALID_INPUT', 'SQLite cannot store NaN');
}

const NUMERIC = /^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?$/;

function taggedLiteral(value: Exclude<CellValue, null | boolean | number | string>): string {
  switch (value.$t) {
    case 'bigint':
    case 'decimal':
      if (!NUMERIC.test(value.v)) throw suiteError('INVALID_INPUT', `${value.v} is not a number`);
      return value.v;
    case 'bytes':
      return `X'${Buffer.from(value.base64, 'base64').toString('hex')}'`;
    case 'binary':
      if (value.hex.length !== value.size * 2)
        throw suiteError(
          'INVALID_INPUT',
          'Only the first bytes of this binary value are known; load it in full first',
        );
      return `X'${value.hex}'`;
    case 'date':
    case 'time':
    case 'timestamp':
    case 'interval':
    case 'json':
    case 'other':
      return textLiteral(value.v);
    case 'array':
      throw suiteError('INVALID_INPUT', 'SQLite has no array values');
    case 'large':
      throw suiteError('INVALID_INPUT', 'Only a preview of this value is loaded; load it in full first');
  }
}

/** A value as SQL. SQLite has no DEFAULT keyword in expressions, so `{ $default: true }` is the column's default. */
export function literal(value: EditValue, column?: Pick<ColumnDef, 'default'>): string {
  if (value === null) return 'NULL';
  if (typeof value === 'boolean') return value ? '1' : '0';
  if (typeof value === 'number') return numberLiteral(value);
  if (typeof value === 'string') return textLiteral(value);
  if ('$default' in value) return column?.default ?? 'NULL';
  return taggedLiteral(value);
}
