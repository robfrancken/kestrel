import { framedLines } from '#core/servers/remote';

// A read's framed output (monitor applet design §4.4), grouped by key in the order the Server sent it. Lines with
// another marker (a login banner, a profile's echo, log text that looks like a frame) are never read: monitor.sh frames
// nothing it hasn't stripped of control characters, and sends log bytes as base64.

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000a-\u001f\u007f]/g;

export class Framed {
  private readonly keys = new Map<string, string[][]>();

  constructor(output: string, marker: string) {
    for (const [key = '', ...fields] of framedLines(output, marker)) {
      const rows = this.keys.get(key);
      const clean = fields.map((field) => field.replace(CONTROL, ''));
      if (rows) rows.push(clean);
      else this.keys.set(key, [clean]);
    }
  }

  /** Every row under `key`, each its fields. */
  rows(key: string): string[][] {
    return this.keys.get(key) ?? [];
  }

  /** The first field of each row under `key`: a command's output lines, as `lines` framed them. */
  lines(key: string): string[] {
    return this.rows(key)
      .filter((row) => row.length === 1)
      .map(([line = '']) => line);
  }

  /** The first row's first field, or null. */
  value(key: string): string | null {
    return this.keys.get(key)?.[0]?.[0] ?? null;
  }

  has(key: string): boolean {
    return this.keys.has(key);
  }

  /** The keys sent, so a parse can find `prefix<US>id` keys. */
  keysWith(prefix: string): string[] {
    return [...this.keys.keys()].filter((key) => key.startsWith(prefix));
  }
}

/** A whole number from the Server, or null when it isn't one. */
export function count(text: string | null | undefined, max = Number.MAX_SAFE_INTEGER): number | null {
  if (text === null || text === undefined || !/^\d{1,16}$/.test(text)) return null;
  const n = Number(text);
  return n <= max ? n : null;
}

/** A decimal number from the Server, or null. */
export function decimal(text: string | null | undefined): number | null {
  if (text === null || text === undefined || !/^-?\d{1,16}(?:\.\d{1,9})?$/.test(text)) return null;
  return Number(text);
}
