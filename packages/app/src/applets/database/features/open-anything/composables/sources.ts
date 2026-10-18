import type { ObjectKind, ObjectRef } from '@suite/contracts';

// Open Anything's sources and actions (WP 2.1 item 8): objects from schema.search, saved queries, connections and
// recent objects; each item's default action goes through command ids, with fallbacks while a command's feature
// isn't built yet.

/** Kinds whose default action opens their data (table → data). */
const DATA_KINDS = new Set<ObjectKind>(['table', 'view', 'materializedView', 'partition', 'foreignTable']);

export function objectAction(
  ref: ObjectRef,
  exists: (commandId: string) => boolean,
  newTab: boolean,
): { command: string; args: Record<string, unknown> } | null {
  if (DATA_KINDS.has(ref.kind) && exists('tableBrowser.open'))
    return { command: 'tableBrowser.open', args: newTab ? { ref, newTab: true } : { ref } };
  return exists('explorer.showDdl') ? { command: 'explorer.showDdl', args: { ref } } : null;
}
