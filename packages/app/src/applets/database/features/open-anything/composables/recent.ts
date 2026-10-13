import { ObjectRefSchema, type ObjectRef } from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';

// Recently opened objects per connection (WP 2.1 item 9), kept in uiState, newest first. Updated when an object
// opens from the palette, and when a tab whose payload names an object (`payload.ref`) becomes active.

export const RECENT_LIMIT = 20;

export const recentKey = (connectionId: string): string => `openAnything.recent:${connectionId}`;

const same = (a: ObjectRef, b: ObjectRef): boolean =>
  a.connectionId === b.connectionId &&
  a.database === b.database &&
  a.schema === b.schema &&
  a.name === b.name &&
  a.kind === b.kind &&
  (a.signature ?? null) === (b.signature ?? null);

export function pushRecent(list: readonly ObjectRef[], ref: ObjectRef, limit: number): ObjectRef[] {
  return [ref, ...list.filter((r) => !same(r, ref))].slice(0, limit);
}

/** The stored list; anything unreadable counts as empty. */
export function parseRecent(value: unknown): ObjectRef[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    const parsed = ObjectRefSchema.safeParse(item);
    return parsed.success ? [parsed.data] : [];
  });
}

/** The object a tab shows, when its payload names one. */
export function refOfPayload(payload: unknown): ObjectRef | null {
  const ref = (payload as { ref?: unknown } | null)?.ref;
  const parsed = ObjectRefSchema.safeParse(ref);
  return parsed.success && parsed.data.kind !== 'database' && parsed.data.kind !== 'schema'
    ? parsed.data
    : null;
}

export async function loadRecent(core: CoreClient, connectionId: string): Promise<ObjectRef[]> {
  return parseRecent((await core.uiState.get({ key: recentKey(connectionId) })).value);
}

/** Records one opened object; saves are serialized so two quick opens both land. */
let queue: Promise<unknown> = Promise.resolve();
export function recordRecent(core: CoreClient, ref: ObjectRef): Promise<void> {
  const plain: ObjectRef = JSON.parse(JSON.stringify(ref)) as ObjectRef;
  const next = queue.then(async () => {
    const list = await loadRecent(core, plain.connectionId);
    await core.uiState.set({
      key: recentKey(plain.connectionId),
      value: pushRecent(list, plain, RECENT_LIMIT),
    });
  });
  queue = next.catch(() => undefined);
  return next;
}
