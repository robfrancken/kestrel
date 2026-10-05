import type { CellValue } from '@suite/contracts';

// Window forms of values (spec 02 §2.5): rows carry `binary` with the first 64 bytes, and text, JSON and binary over
// 256 KB become `large` previews. The store keeps full values (binary as `bytes`, which drivers append) for cell().

export const LARGE_BYTES = 256 * 1024;
const PREVIEW_CHARS = 1000;
const BINARY_PREVIEW_BYTES = 64;

/** The UTF-8 size of `text`, computed only when the length alone can't decide against `limit`. */
function utf8Over(text: string, limit: number): number | null {
  if (text.length * 3 <= limit) return null;
  const size = Buffer.byteLength(text, 'utf8');
  return size > limit ? size : null;
}

/** The first characters of `text`, never ending in half a surrogate pair. */
function head(text: string): string {
  const cut = text.slice(0, PREVIEW_CHARS);
  const last = cut.charCodeAt(cut.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut;
}

/** Decoded size of a base64 string. */
export function base64Size(base64: string): number {
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
  return (base64.length / 4) * 3 - padding;
}

function binaryPreview(base64: string): string {
  return Buffer.from(base64.slice(0, Math.ceil(BINARY_PREVIEW_BYTES / 3) * 4 + 4), 'base64')
    .subarray(0, BINARY_PREVIEW_BYTES)
    .toString('hex');
}

/** What a window shows for `value`: the value itself, a `binary` preview or a `large` preview. */
export function windowValue(value: CellValue, largeBytes = LARGE_BYTES): CellValue {
  if (typeof value === 'string') {
    const size = utf8Over(value, largeBytes);
    return size === null ? value : { $t: 'large', kind: 'text', size, preview: head(value) };
  }
  if (value === null || typeof value !== 'object') return value;
  if (value.$t === 'json') {
    const size = utf8Over(value.v, largeBytes);
    return size === null ? value : { $t: 'large', kind: 'json', size, preview: head(value.v) };
  }
  if (value.$t === 'bytes') {
    const size = base64Size(value.base64);
    const hex = binaryPreview(value.base64);
    return size > largeBytes
      ? { $t: 'large', kind: 'binary', size, preview: hex }
      : { $t: 'binary', size, hex };
  }
  return value;
}

/** True when the window shows something other than the stored value. */
export function differsInWindow(value: CellValue, largeBytes = LARGE_BYTES): boolean {
  return windowValue(value, largeBytes) !== value;
}

/** The window form of a row; returns `row` itself when nothing changes. */
export function windowRow(row: CellValue[], largeBytes = LARGE_BYTES): CellValue[] {
  let out: CellValue[] | null = null;
  for (let i = 0; i < row.length; i++) {
    const value = row[i] ?? null;
    const shown = windowValue(value, largeBytes);
    if (shown !== value) {
      out ??= row.slice();
      out[i] = shown;
    }
  }
  return out ?? row;
}

/** What results.cell returns: the full value, with binary as `bytes` when every byte is known. */
export function fullValue(value: CellValue): CellValue {
  if (
    value !== null &&
    typeof value === 'object' &&
    value.$t === 'binary' &&
    value.hex.length === value.size * 2
  )
    return { $t: 'bytes', base64: Buffer.from(value.hex, 'hex').toString('base64') };
  return value;
}
