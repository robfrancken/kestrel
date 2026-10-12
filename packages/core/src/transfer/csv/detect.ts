// CSV format detection (WP 2.5 item 3): encoding (BOM, UTF-8 validity, then latin1), delimiter among , ; tab |, and
// whether the first row is a header.

export type CsvEncoding = 'utf8' | 'utf16le' | 'latin1';

export const DELIMITERS = [',', ';', '\t', '|'] as const;

/** The encoding of a file from its first bytes, and the length of its byte-order mark. */
export function detectEncoding(sample: Uint8Array): { encoding: CsvEncoding; bom: number } {
  if (sample[0] === 0xef && sample[1] === 0xbb && sample[2] === 0xbf) return { encoding: 'utf8', bom: 3 };
  if (sample[0] === 0xff && sample[1] === 0xfe) return { encoding: 'utf16le', bom: 2 };
  try {
    // `stream: true` accepts a character cut off at the end of the sample.
    new TextDecoder('utf-8', { fatal: true }).decode(sample, { stream: true });
    return { encoding: 'utf8', bom: 0 };
  } catch {
    return { encoding: 'latin1', bom: 0 };
  }
}

/** Per record, how often `delimiter` occurs outside quotes, over the first `maxRecords` records. */
function countsPerRecord(text: string, delimiter: string, quote: string, maxRecords: number): number[] {
  const counts: number[] = [];
  let count = 0;
  let quoted = false;
  let empty = true;
  for (let i = 0; i < text.length && counts.length < maxRecords; i++) {
    const c = text[i];
    if (c === quote) {
      quoted = !quoted;
      empty = false;
    } else if (!quoted && (c === '\n' || c === '\r')) {
      if (!empty) counts.push(count);
      count = 0;
      empty = true;
    } else {
      if (!quoted && c === delimiter) count++;
      empty = false;
    }
  }
  if (!empty && counts.length < maxRecords) counts.push(count);
  return counts;
}

/**
 * The candidate that splits the most records the same way: the share of records with the most common non-zero
 * count wins, then the higher count, then the order of DELIMITERS. Comma when nothing splits.
 */
export function detectDelimiter(text: string, quote: string): string {
  let best: { delimiter: string; share: number; mode: number } | null = null;
  for (const delimiter of DELIMITERS) {
    const counts = countsPerRecord(text, delimiter, quote, 50);
    const frequency = new Map<number, number>();
    for (const n of counts) if (n > 0) frequency.set(n, (frequency.get(n) ?? 0) + 1);
    let mode = 0;
    let seen = 0;
    for (const [n, times] of frequency)
      if (times > seen || (times === seen && n > mode)) [mode, seen] = [n, times];
    if (mode === 0) continue;
    const share = seen / counts.length;
    if (!best || share > best.share || (share === best.share && mode > best.mode))
      best = { delimiter, share, mode };
  }
  return best?.delimiter ?? ',';
}

const TYPED = [/^[+-]?\d+(\.\d+)?$/, /^(true|false)$/i, /^\d{4}-\d{2}-\d{2}([ T].*)?$/, /^[[{]/];

/** A header row: every cell filled in, the names distinct, and none of them a number, boolean, date or JSON. */
export function detectHeader(rows: string[][]): boolean {
  const first = rows[0];
  if (!first || first.length === 0) return false;
  if (first.some((cell) => cell.trim() === '')) return false;
  if (new Set(first).size !== first.length) return false;
  return !first.some((cell) => TYPED.some((pattern) => pattern.test(cell.trim())));
}
