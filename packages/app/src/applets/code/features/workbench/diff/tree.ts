import type { CodeEntry, CodeProperty, CodeValueNode } from '@suite/contracts';

// Query-lens design §6.2 "Result and dumps": a tree diff of two runs' values. It matches map keys, list indexes and,
// for lists of models, `class#key`. It ignores `id` (PHP's spl_object_id, new in every run), reports an unchanged
// subtree as one `same` node for the view to collapse, and shows a changed scalar as old → new.

export type TreeDiff =
  | { kind: 'same'; node: CodeValueNode }
  | { kind: 'changed'; before: CodeValueNode; after: CodeValueNode }
  | { kind: 'added'; after: CodeValueNode }
  | { kind: 'removed'; before: CodeValueNode }
  | { kind: 'children'; before: CodeValueNode; after: CodeValueNode; entries: TreeDiffEntry[] };

export interface TreeDiffEntry {
  key: string | number;
  /** Which of a model's or an object's lists the entry is from; arrays and collections have none. */
  group?: 'attribute' | 'relation' | 'property';
  diff: TreeDiff;
}

/** One side's child, under the id it's matched by. */
interface Child {
  id: string;
  key: string | number;
  value: CodeValueNode;
}

/** The diff of two values: null only when neither side has one. A `same` diff holds the newer value. */
export function diffValues(before: CodeValueNode | null, after: CodeValueNode | null): TreeDiff | null {
  if (before === null) return after === null ? null : { kind: 'added', after };
  if (after === null) return { kind: 'removed', before };
  return diffNodes(before, after);
}

function diffNodes(before: CodeValueNode, after: CodeValueNode): TreeDiff {
  // Most of two runs' trees are alike, and a deep comparison stops at the first difference: only the branches that
  // differ get matched entry by entry.
  if (equalNodes(before, after)) return { kind: 'same', node: after };
  const entries = matchChildren(before, after);
  if (entries === null) return { kind: 'changed', before, after };
  // Entries matched by key can be alike in another order: a reordered list of models, or a map's keys.
  if (sameHead(before, after) && entries.every((entry) => entry.diff.kind === 'same'))
    return { kind: 'same', node: after };
  return { kind: 'children', before, after, entries };
}

/** Deep equality, ignoring `id` everywhere: entries in order, keys and values alike. */
function equalNodes(a: CodeValueNode, b: CodeValueNode): boolean {
  if (!sameHead(a, b)) return false;
  if ((a.type === 'array' || a.type === 'collection') && (b.type === 'array' || b.type === 'collection'))
    return equalEntries(a.items, b.items);
  if (a.type === 'object' && b.type === 'object') return equalProperties(a.properties, b.properties);
  if (a.type === 'model' && b.type === 'model')
    return equalEntries(a.attributes, b.attributes) && equalEntries(a.relations, b.relations);
  return true;
}

/** One type, and alike in every field but `id` and the children (a container's head; all of a scalar). */
function sameHead(a: CodeValueNode, b: CodeValueNode): boolean {
  switch (a.type) {
    case 'null':
      return b.type === 'null';
    case 'bool':
      return b.type === 'bool' && a.value === b.value;
    case 'int':
      return b.type === 'int' && a.value === b.value;
    case 'float':
      return b.type === 'float' && a.value === b.value;
    case 'string':
      return (
        b.type === 'string' && a.value === b.value && a.length === b.length && a.truncated === b.truncated
      );
    case 'array':
      return b.type === 'array' && a.count === b.count && a.list === b.list && a.truncated === b.truncated;
    case 'object':
      return b.type === 'object' && a.class === b.class && a.truncated === b.truncated;
    case 'model':
      return (
        b.type === 'model' &&
        a.class === b.class &&
        a.key === b.key &&
        a.exists === b.exists &&
        a.truncated === b.truncated &&
        (a.hidden?.join('\n') ?? '') === (b.hidden?.join('\n') ?? '')
      );
    case 'collection':
      return (
        b.type === 'collection' && a.class === b.class && a.count === b.count && a.truncated === b.truncated
      );
    case 'date':
      return b.type === 'date' && a.class === b.class && a.iso === b.iso && a.timezone === b.timezone;
    case 'enum':
      return b.type === 'enum' && a.class === b.class && a.case === b.case && a.value === b.value;
    case 'resource':
      return b.type === 'resource' && a.kind === b.kind;
    case 'closure':
      return b.type === 'closure' && a.file === b.file && a.line === b.line;
    case 'truncated':
      return b.type === 'truncated' && a.reason === b.reason && a.class === b.class;
    case 'redacted':
      return b.type === 'redacted' && a.reason === b.reason;
  }
}

function equalEntries(a: CodeEntry[], b: CodeEntry[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const [left, right] = [a[i] as CodeEntry, b[i] as CodeEntry];
    if (left.key !== right.key || !equalNodes(left.value, right.value)) return false;
  }
  return true;
}

function equalProperties(a: CodeProperty[], b: CodeProperty[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const [left, right] = [a[i] as CodeProperty, b[i] as CodeProperty];
    if (
      left.name !== right.name ||
      left.visibility !== right.visibility ||
      !equalNodes(left.value, right.value)
    )
      return false;
  }
  return true;
}

/**
 * The entries of two containers of one type (and, for objects, models and collections, one class), matched; null
 * when the two don't compare entry by entry, which shows them as changed.
 */
function matchChildren(before: CodeValueNode, after: CodeValueNode): TreeDiffEntry[] | null {
  if (
    (before.type === 'array' && after.type === 'array') ||
    (before.type === 'collection' && after.type === 'collection' && before.class === after.class)
  ) {
    // Spec §6.6: list items that move show a change at every later index, except in lists of models.
    const byModel = isModelList(before.items) && isModelList(after.items);
    return match(items(before.items, byModel), items(after.items, byModel));
  }
  if (before.type === 'object' && after.type === 'object' && before.class === after.class)
    return match(properties(before.properties), properties(after.properties), 'property');
  if (before.type === 'model' && after.type === 'model' && before.class === after.class)
    // Attributes and relations are matched apart, so an attribute and a relation of one name don't collide.
    return [
      ...match(items(before.attributes, false), items(after.attributes, false), 'attribute'),
      ...match(items(before.relations, false), items(after.relations, false), 'relation'),
    ];
  return null;
}

/** Every item is a model with a key, so it can be matched by `class#key` wherever the list holds it. */
function isModelList(entries: CodeEntry[]): boolean {
  return entries.every((entry) => entry.value.type === 'model' && entry.value.key !== null);
}

function items(entries: CodeEntry[], byModel: boolean): Child[] {
  return numbered(
    entries.map(({ key, value }) => ({
      // An int key and a string key of the same text are different keys, so the id keeps the type.
      id: byModel && value.type === 'model' ? `${value.class}#${value.key}` : `${typeof key}:${key}`,
      key,
      value,
    })),
  );
}

function properties(list: CodeProperty[]): Child[] {
  // The visibility is part of the id: a property that changed it shows as removed and added rather than the same,
  // and a parent's private property and a child's of one name stay apart.
  return numbered(
    list.map(({ name, visibility, value }) => ({ id: `${visibility} ${name}`, key: name, value })),
  );
}

/**
 * Matches two sides' children by id. Entries follow the after side; a removed one follows the entry that preceded it
 * in before and is still there, or leads when there is none.
 */
function match(before: Child[], after: Child[], group?: TreeDiffEntry['group']): TreeDiffEntry[] {
  const was = new Map(before.map((child) => [child.id, child]));
  const kept = new Set(after.map((child) => child.id));
  const removedAfter = new Map<string | null, TreeDiffEntry[]>();
  let anchor: string | null = null;
  for (const child of before) {
    if (kept.has(child.id)) anchor = child.id;
    else append(removedAfter, anchor, entry(child.key, group, { kind: 'removed', before: child.value }));
  }
  const entries = [...(removedAfter.get(null) ?? [])];
  for (const child of after) {
    const old = was.get(child.id);
    const diff: TreeDiff = old ? diffNodes(old.value, child.value) : { kind: 'added', after: child.value };
    entries.push(entry(child.key, group, diff));
    for (const removed of removedAfter.get(child.id) ?? []) entries.push(removed);
  }
  return entries;
}

/**
 * Gives a repeated id its occurrence number (one model twice in a list), so occurrences match in order and each id is
 * unique within its side.
 */
function numbered(children: Child[]): Child[] {
  const seen = new Map<string, number>();
  for (const child of children) {
    const n = seen.get(child.id) ?? 0;
    seen.set(child.id, n + 1);
    if (n > 0) child.id = `${child.id}\n${n}`;
  }
  return children;
}

function entry(key: string | number, group: TreeDiffEntry['group'], diff: TreeDiff): TreeDiffEntry {
  return group === undefined ? { key, diff } : { key, group, diff };
}

function append<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}
