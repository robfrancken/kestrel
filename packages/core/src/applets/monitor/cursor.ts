import { suiteError } from '@suite/contracts';

// Monitor applet design §4.13: a page's opaque cursor, base64url JSON of the last row's sort key, checked when it
// comes back; one that doesn't check is INVALID_INPUT invalidRange. Shared by the Phase 1 lists (api.ts) and the
// findings (vulns/service.ts).

export const encodeCursor = (value: unknown): string =>
  Buffer.from(JSON.stringify(value)).toString('base64url');

/** The cursor's value; undefined without one; INVALID_INPUT invalidRange for one `check` refuses. */
export function decodeCursor<T>(
  cursor: string | undefined,
  check: (value: unknown) => value is T,
): T | undefined {
  if (cursor === undefined) return undefined;
  try {
    const value = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as unknown;
    if (check(value)) return value;
  } catch {
    // falls through
  }
  throw suiteError('INVALID_INPUT', 'Not a cursor from this list', { data: { reason: 'invalidRange' } });
}

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;
