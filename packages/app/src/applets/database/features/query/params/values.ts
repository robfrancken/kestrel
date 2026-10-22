import type { CellValue } from '@suite/contracts';

// A parameter's value as the user types it (WP 5.13, plan §2.4), and the CellValue query.run sends for it.

export type ParamType = 'auto' | 'text' | 'number' | 'boolean' | 'json';
export const PARAM_TYPES: readonly ParamType[] = ['auto', 'text', 'number', 'boolean', 'json'];

/** One row of the values dialog. */
export interface ParamDraft {
  text: string;
  type: ParamType;
  isNull: boolean;
}

export type ParamValueError = 'number' | 'boolean' | 'json';

export const emptyDraft = (): ParamDraft => ({ text: '', type: 'auto', isNull: false });

const INTEGER = /^[+-]?\d+$/;
const DECIMAL = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i;
/** What auto reads as a number: no leading zeros or plus, so `01234` stays text. */
const CANONICAL_INTEGER = /^-?(?:0|[1-9]\d*)$/;
const CANONICAL_DECIMAL = /^-?(?:0|[1-9]\d*)\.\d+$/;

/** An integer as a number when it fits, else as an exact bigint. */
function integer(text: string): CellValue {
  const n = Number(text);
  return Number.isSafeInteger(n) ? n : { $t: 'bigint', v: text };
}

/** A decimal as a number when a double keeps it exactly as written, else as an exact decimal. */
const decimal = (text: string): CellValue =>
  String(Number(text)) === text ? Number(text) : { $t: 'decimal', v: text };

/** The value a draft sends, or why it can't be sent. */
export function toParamValue(draft: ParamDraft): { value: CellValue } | { error: ParamValueError } {
  if (draft.isNull) return { value: null };
  const text = draft.text;
  switch (draft.type) {
    case 'text':
      return { value: text };
    case 'number':
      if (INTEGER.test(text)) return { value: integer(text) };
      if (DECIMAL.test(text)) return { value: decimal(text) };
      return { error: 'number' };
    case 'boolean': {
      const word = text.toLowerCase();
      if (word === 'true' || word === '1') return { value: true };
      if (word === 'false' || word === '0') return { value: false };
      return { error: 'boolean' };
    }
    case 'json':
      try {
        JSON.parse(text);
        return { value: { $t: 'json', v: text } };
      } catch {
        return { error: 'json' };
      }
    case 'auto':
      if (CANONICAL_INTEGER.test(text)) return { value: integer(text) };
      if (CANONICAL_DECIMAL.test(text) && String(Number(text)) === text) return { value: Number(text) };
      return { value: text };
  }
}

/** A recorded value (history, a hand-off) as a draft that sends it again. */
export function fromCellValue(value: CellValue): ParamDraft {
  if (value === null) return { text: '', type: 'auto', isNull: true };
  if (typeof value === 'string') return { text: value, type: 'text', isNull: false };
  if (typeof value === 'number') return { text: String(value), type: 'number', isNull: false };
  if (typeof value === 'boolean') return { text: String(value), type: 'boolean', isNull: false };
  switch (value.$t) {
    case 'bigint':
    case 'decimal':
      return { text: value.v, type: 'number', isNull: false };
    case 'json':
      return { text: value.v, type: 'json', isNull: false };
    case 'array':
      return { text: JSON.stringify(value.v), type: 'text', isNull: false };
    case 'binary':
      return { text: value.hex, type: 'text', isNull: false };
    case 'bytes':
      return { text: value.base64, type: 'text', isNull: false };
    case 'large':
      return { text: value.preview, type: 'text', isNull: false };
    default:
      return { text: value.v, type: 'text', isNull: false };
  }
}
