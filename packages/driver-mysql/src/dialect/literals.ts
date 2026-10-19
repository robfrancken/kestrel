import { suiteError, type EditValue } from '@suite/contracts';

// Literals (WP 1.2 item 10). Strings double their quotes; unless the session has NO_BACKSLASH_ESCAPES, backslash
// is an escape character too, so it and NUL, CR, LF and ^Z are escaped. With NO_BACKSLASH_ESCAPES a backslash is
// an ordinary character and escaping it would change the value. Binary is X'…'.
//
// For no session in particular (`noBackslashEscapes` null: SQL text that leaves the session it was written for,
// such as copied or exported INSERTs, ROB-100), a string value must read the same under every sql_mode. Doubled
// quotes do, with and without NO_BACKSLASH_ESCAPES and ANSI_QUOTES (which only changes double quotes). A backslash
// doesn't, and a control character may not survive whatever carries the text (line endings, the mysql client's
// refusal of NUL), so a string with either is written as its UTF-8 bytes in hex with their character set,
// _utf8mb4 X'…'. Hex digits also leave nothing for a multi-byte client character set (SET NAMES gbk) to read a
// backslash into.

const NUMERIC_TEXT = /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i;

export function stringLiteral(value: string, noBackslashEscapes: boolean): string {
  if (noBackslashEscapes) return `'${value.replace(/'/g, "''")}'`;
  // eslint-disable-next-line no-control-regex -- NUL and ^Z are exactly what needs escaping
  const body = value.replace(/[\\'\0\n\r\x1a]/g, (c) => {
    switch (c) {
      case "'":
        return "''";
      case '\0':
        return '\\0';
      case '\n':
        return '\\n';
      case '\r':
        return '\\r';
      case '\x1a':
        return '\\Z';
      default:
        return '\\\\';
    }
  });
  return `'${body}'`;
}

/** A string value that reads the same under every sql_mode (see above). */
function portableString(value: string): string {
  // eslint-disable-next-line no-control-regex -- control characters are exactly what needs the hex form
  if (!/[\\\x00-\x1f\x7f]/.test(value)) return `'${value.replace(/'/g, "''")}'`;
  return `_utf8mb4 X'${Buffer.from(value, 'utf8').toString('hex')}'`;
}

/** A string value: for the session's sql_mode, or for every session (null). */
const stringValue = (value: string, noBackslashEscapes: boolean | null): string =>
  noBackslashEscapes === null ? portableString(value) : stringLiteral(value, noBackslashEscapes);

const hexLiteral = (hex: string): string => {
  if (!/^[0-9a-f]*$/i.test(hex)) throw suiteError('INVALID_INPUT', 'Binary data must be hexadecimal.');
  return `X'${hex.toLowerCase()}'`;
};

function numericText(text: string): string {
  if (!NUMERIC_TEXT.test(text)) throw suiteError('INVALID_INPUT', `'${text.slice(0, 40)}' is not a number.`);
  return text;
}

export function literal(value: EditValue, noBackslashEscapes: boolean | null): string {
  if (value === null) return 'NULL';
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  if (typeof value === 'number') {
    if (!Number.isFinite(value))
      throw suiteError('INVALID_INPUT', `MySQL has no literal for ${String(value)}.`);
    return String(value);
  }
  if (typeof value === 'string') return stringValue(value, noBackslashEscapes);
  if ('$default' in value) return 'DEFAULT';
  switch (value.$t) {
    case 'bigint':
    case 'decimal':
      return numericText(value.v);
    case 'date':
    case 'time':
    case 'timestamp':
    case 'interval':
    case 'json':
      return stringValue(value.v, noBackslashEscapes);
    case 'bytes':
      return hexLiteral(Buffer.from(value.base64, 'base64').toString('hex'));
    case 'binary':
      if (value.hex.length !== value.size * 2)
        throw suiteError(
          'INVALID_INPUT',
          'Only a preview of this binary value is loaded; load the full value to write it.',
        );
      return hexLiteral(value.hex);
    case 'other':
      // GEOMETRY and VECTOR cells are the server's own bytes, in hex; X'…' writes them back unchanged.
      return value.typeName === 'GEOMETRY' || value.typeName === 'VECTOR'
        ? hexLiteral(value.v)
        : stringValue(value.v, noBackslashEscapes);
    case 'array':
      throw suiteError('INVALID_INPUT', 'MySQL has no array values.');
    case 'large':
      throw suiteError(
        'INVALID_INPUT',
        'Only a preview of this value is loaded; load the full value to write it.',
      );
  }
}
