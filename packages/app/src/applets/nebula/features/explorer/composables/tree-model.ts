import type { SuiteError, ObjectKind, ObjectRef, SchemaNode } from '@suite/contracts';

import type { Scope } from '../stores/explorer';
import type { Matcher } from './filter';

// The tree as a flat list of visible rows (WP 2.1 item 2), rebuilt from plain data whenever it changes: no
// per-node watchers, and the list feeds the virtualizer directly. Linear in the number of loaded objects.

/** Kinds that never get a group of their own: containers, partitions (under their table) and indexes. */
const NOT_GROUPS = new Set<ObjectKind>(['database', 'schema', 'partition', 'index']);

/** The kinds the tree groups by, in the engine's order (`capabilities.objectKinds`). */
export function groupKinds(objectKinds: readonly ObjectKind[]): ObjectKind[] {
  return objectKinds.filter((k) => !NOT_GROUPS.has(k));
}

interface RowBase {
  id: string;
  depth: number;
}
export type TreeRow =
  | (RowBase & { type: 'scope'; scope: Scope; open: boolean; loading: boolean })
  | (RowBase & { type: 'group'; scopeKey: string; kind: ObjectKind; count: number; open: boolean })
  | (RowBase & {
      type: 'object';
      scopeKey: string;
      node: SchemaNode;
      highlights: number[];
      expandable: boolean;
      open: boolean;
    })
  | (RowBase & { type: 'loading'; scopeKey: string })
  | (RowBase & { type: 'error'; scopeKey: string; error: SuiteError })
  | (RowBase & { type: 'empty'; scopeKey: string });

/** The key of a scope: what schema.objects is called with. */
export const scopeKey = (database: string | null, schema: string | null): string =>
  `${database ?? ''}\u0000${schema ?? ''}`;

export const objectId = (scope: Scope, ref: ObjectRef): string =>
  `${ref.kind}.${scope.label}.${ref.name}${ref.signature ? `(${ref.signature})` : ''}`;
export const groupId = (scope: Scope, kind: ObjectKind): string => `group.${scope.label}.${kind}`;
export const scopeId = (scope: Scope): string =>
  `${scope.kind === 'schema' ? 'schema' : 'database'}.${scope.label}`;

export interface TreeInput {
  scopes: readonly Scope[];
  objects: ReadonlyMap<string, readonly SchemaNode[]>;
  loading: ReadonlySet<string>;
  errors: ReadonlyMap<string, SuiteError>;
  /** Open state by node id (a scope's id for this purpose is its key), with the node's default. */
  isOpen(id: string, fallback: boolean): boolean;
  kinds: readonly ObjectKind[];
  /** The filter: only matching objects show, and every container opens. */
  match: Matcher | null;
  /** Objects from schema.search, by scope key, shown as matches too (big schemas). */
  extra?: ReadonlyMap<string, ReadonlyMap<string, number[]>>;
}

const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });
const sortedCache = new WeakMap<readonly SchemaNode[], readonly SchemaNode[]>();

/** A scope's objects sorted by name, computed once per loaded list. */
function sorted(nodes: readonly SchemaNode[]): readonly SchemaNode[] {
  let found = sortedCache.get(nodes);
  if (!found) {
    found = [...nodes].sort((a, b) => collator.compare(a.ref.name, b.ref.name));
    sortedCache.set(nodes, found);
  }
  return found;
}

export function buildRows(input: TreeInput): TreeRow[] {
  const { match } = input;
  const rows: TreeRow[] = [];
  for (const scope of input.scopes) {
    const root = scope.kind === 'root';
    const loaded = input.objects.get(scope.key);
    const nodes = loaded ? sorted(loaded) : undefined;
    const scopeOpen = root || match !== null || input.isOpen(scope.key, false);
    const groupsDepth = root ? 0 : 1;
    const groupRows: TreeRow[] = [];
    if (nodes) {
      const extra = input.extra?.get(scope.key);
      const hits = (node: SchemaNode): number[] | null => {
        if (!match) return [];
        return match(node.ref.name) ?? extra?.get(node.ref.name) ?? null;
      };
      const partitions = new Map<string, SchemaNode[]>();
      const names = new Set(nodes.filter((n) => n.ref.kind !== 'partition').map((n) => n.ref.name));
      for (const n of nodes)
        if (n.ref.kind === 'partition' && n.parentName !== undefined && names.has(n.parentName))
          partitions.set(n.parentName, [...(partitions.get(n.parentName) ?? []), n]);
      for (const kind of input.kinds) {
        const members = nodes.filter(
          (n) =>
            n.ref.kind === kind ||
            // A partition whose parent isn't listed sits with the tables.
            (kind === 'table' && n.ref.kind === 'partition' && !names.has(n.parentName ?? '')),
        );
        const objectRows: TreeRow[] = [];
        const id = groupId(scope, kind);
        const groupOpen = match !== null || input.isOpen(id, true);
        let count = 0;
        for (const member of members) {
          const children = member.ref.kind === 'table' ? (partitions.get(member.ref.name) ?? []) : [];
          const own = hits(member);
          const childHits = children.map((c) => [c, hits(c)] as const).filter(([, h]) => h !== null);
          if (own === null && childHits.length === 0) continue;
          count++;
          if (!groupOpen) continue;
          const memberId = objectId(scope, member.ref);
          const open =
            children.length > 0 && (match !== null ? childHits.length > 0 : input.isOpen(memberId, false));
          objectRows.push({
            type: 'object',
            id: memberId,
            depth: groupsDepth + 1,
            scopeKey: scope.key,
            node: member,
            highlights: own ?? [],
            expandable: children.length > 0,
            open,
          });
          if (open)
            for (const [child, h] of match !== null ? childHits : children.map((c) => [c, []] as const))
              objectRows.push({
                type: 'object',
                id: objectId(scope, child.ref),
                depth: groupsDepth + 2,
                scopeKey: scope.key,
                node: child,
                highlights: h ? [...h] : [],
                expandable: false,
                open: false,
              });
        }
        if (count === 0) continue;
        groupRows.push({
          type: 'group',
          id,
          depth: groupsDepth,
          scopeKey: scope.key,
          kind,
          count,
          open: groupOpen,
        });
        groupRows.push(...objectRows);
      }
    }
    // While filtering, a loaded scope without matches is hidden.
    if (match !== null && nodes && groupRows.length === 0) continue;
    if (!root)
      rows.push({
        type: 'scope',
        id: scopeId(scope),
        depth: 0,
        scope,
        open: scopeOpen,
        loading: input.loading.has(scope.key),
      });
    if (!scopeOpen) continue;
    const error = input.errors.get(scope.key);
    if (error)
      rows.push({
        type: 'error',
        id: `error.${scope.label}`,
        depth: groupsDepth,
        scopeKey: scope.key,
        error,
      });
    else if (!nodes) {
      if (input.loading.has(scope.key) || match === null)
        rows.push({ type: 'loading', id: `loading.${scope.label}`, depth: groupsDepth, scopeKey: scope.key });
    } else if (groupRows.length === 0)
      rows.push({ type: 'empty', id: `empty.${scope.label}`, depth: groupsDepth, scopeKey: scope.key });
    else rows.push(...groupRows);
  }
  return rows;
}

/** Kinds whose default action opens their data (spec WP 2.1 item 4); partitions and foreign tables are tables. */
const DATA_KINDS = new Set<ObjectKind>(['table', 'view', 'materializedView', 'partition', 'foreignTable']);

/** What Enter or a double-click runs for an object: its data where tableBrowser.open exists, else its DDL. */
export function defaultAction(
  ref: ObjectRef,
  exists: (commandId: string) => boolean,
): { command: string; args: { ref: ObjectRef } } | null {
  if (DATA_KINDS.has(ref.kind) && exists('tableBrowser.open'))
    return { command: 'tableBrowser.open', args: { ref } };
  return exists('explorer.showDdl') ? { command: 'explorer.showDdl', args: { ref } } : null;
}
