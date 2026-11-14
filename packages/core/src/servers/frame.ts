// Marker-framed output, which every read script on a Server prints (servers/remote.ts runs them): each line
// `\x1e<marker>\x1f<key>\x1f<field>…`, the marker 32 hex characters fresh for each run (newMarker), so a line with
// another marker (a login banner, a profile's echo, log text that looks like a frame) is never read as a result.

/** A script's marker: 32 hex characters. */
export const MARKER_PATTERN = /^[0-9a-f]{32}$/;

/** Throws unless `marker` is one; `subject` names it in the message ("A job marker"). */
export function checkMarker(marker: string, subject = 'A marker'): void {
  if (!MARKER_PATTERN.test(marker)) throw new Error(`${subject} is 32 hex characters`);
}

/**
 * The marker-framed lines of `output` (`\x1e<marker>\x1f<field>\x1f<field>…`), as their fields. `whole`: only the lines
 * that end with a newline, for a script that ends each one so: a last line the output cap cut short could read as
 * another (`0.0.0.0:3306` cut to `0.0.0.0:33`; review of #402).
 */
export function framedLines(
  output: string,
  marker: string,
  { whole = false }: { whole?: boolean } = {},
): string[][] {
  const prefix = `\x1e${marker}\x1f`;
  const lines = output.split('\n');
  return (whole ? lines.slice(0, -1) : lines)
    .filter((line) => line.startsWith(prefix))
    .map((line) => line.slice(prefix.length).split('\x1f'));
}

// A read's framed output grouped by key, in the order the Server sent it (the monitor applet's reads, monitor applet
// design §4.4): monitor.sh frames nothing it hasn't stripped of control characters, and sends log bytes as base64.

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
