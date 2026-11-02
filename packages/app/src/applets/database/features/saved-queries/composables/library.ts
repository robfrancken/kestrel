import type { SavedQuery, SavedQueryFolder } from '@suite/contracts';
import { readonly, ref, shallowRef, type Ref, type ShallowRef } from 'vue';

import type { CoreClient } from '#app/shell/types';

// The saved-query library (WP 2.3 item 8): folders and queries from savedQueries.list, kept in shallow refs and
// changed optimistically. A move the core rejects is put back.

export type SavedQueriesApi = CoreClient['savedQueries'];

export type TreeNode =
  | { kind: 'folder'; id: string; folder: SavedQueryFolder; children: TreeNode[] }
  | { kind: 'query'; id: string; query: SavedQuery };

const byOrder = <T extends { order: number; name: string }>(a: T, b: T): number =>
  a.order - b.order || a.name.localeCompare(b.name);

/**
 * Folders first, then queries, each by `order`. With `text`, only queries whose name or SQL contains it
 * (case-insensitive) are kept, with the folders on their path.
 */
export function buildTree(
  folders: readonly SavedQueryFolder[],
  queries: readonly SavedQuery[],
  text: string,
): TreeNode[] {
  const needle = text.trim().toLowerCase();
  const matches = (q: SavedQuery): boolean =>
    needle === '' || q.name.toLowerCase().includes(needle) || q.sql.toLowerCase().includes(needle);
  const known = new Set(folders.map((f) => f.id));
  /** A query or folder whose parent no longer exists shows at the top level. */
  const parentOf = (id: string | null): string | null => (id !== null && known.has(id) ? id : null);

  const build = (parentId: string | null, path: Set<string>): TreeNode[] => {
    const subfolders: TreeNode[] = [];
    for (const folder of folders.filter((f) => parentOf(f.parentId) === parentId).sort(byOrder)) {
      if (path.has(folder.id)) continue;
      const children = build(folder.id, new Set([...path, folder.id]));
      if (needle === '' || children.length > 0)
        subfolders.push({ kind: 'folder', id: folder.id, folder, children });
    }
    const leaves: TreeNode[] = queries
      .filter((q) => parentOf(q.folderId) === parentId && matches(q))
      .sort(byOrder)
      .map((query) => ({ kind: 'query', id: query.id, query }));
    return [...subfolders, ...leaves];
  };
  return build(null, new Set());
}

export interface TreeRow {
  node: TreeNode;
  depth: number;
  /** For a folder: whether its children are shown. */
  expanded: boolean;
}

/** The visible rows of a tree, depth first. Everything is expanded while searching. */
export function flattenTree(tree: TreeNode[], collapsed: ReadonlySet<string>, searching: boolean): TreeRow[] {
  const rows: TreeRow[] = [];
  const visit = (nodes: TreeNode[], depth: number): void => {
    for (const node of nodes) {
      const expanded = node.kind === 'folder' && (searching || !collapsed.has(node.id));
      rows.push({ node, depth, expanded });
      if (node.kind === 'folder' && expanded) visit(node.children, depth + 1);
    }
  };
  visit(tree, 0);
  return rows;
}

/** Folders in tree order, indented by depth, for a folder select. */
export function folderOptions(folders: readonly SavedQueryFolder[]): { id: string; label: string }[] {
  const out: { id: string; label: string }[] = [];
  const visit = (nodes: TreeNode[], depth: number): void => {
    for (const node of nodes) {
      if (node.kind !== 'folder') continue;
      out.push({ id: node.id, label: `${'\u00a0\u00a0'.repeat(depth)}${node.folder.name}` });
      visit(node.children, depth + 1);
    }
  };
  visit(buildTree(folders, [], ''), 0);
  return out;
}

export interface Library {
  queries: ShallowRef<readonly SavedQuery[]>;
  folders: ShallowRef<readonly SavedQueryFolder[]>;
  loaded: Readonly<Ref<boolean>>;
  error: Readonly<Ref<string | null>>;
  load(): Promise<void>;
  /** Moves a query into `folderId` at `index` among its queries. Resolves false (and reverts) on failure. */
  moveQuery(id: string, folderId: string | null, index: number): Promise<boolean>;
  /** Moves a folder under `parentId` (last). Refuses a move into itself or a descendant. */
  moveFolder(id: string, parentId: string | null): Promise<boolean>;
  renameQuery(id: string, name: string): Promise<void>;
  renameFolder(id: string, name: string): Promise<void>;
  deleteQuery(id: string): Promise<void>;
  deleteFolder(id: string): Promise<void>;
  createFolder(name: string, parentId: string | null): Promise<SavedQueryFolder>;
}

const message = (cause: unknown): string => (cause instanceof Error ? cause.message : String(cause));

/**
 * Reloads a loaded library when saved queries or folders change anywhere (WP 5.20: another window, an import or sync).
 * Returns the unsubscribe function.
 */
export function followChanges(library: Library, core: Pick<CoreClient, 'on'>): () => void {
  return core.on('savedQueries.changed', () => {
    if (library.loaded.value) void library.load();
  });
}

export function createLibrary(api: SavedQueriesApi): Library {
  const queries = shallowRef<readonly SavedQuery[]>([]);
  const folders = shallowRef<readonly SavedQueryFolder[]>([]);
  const loaded = ref(false);
  const error = ref<string | null>(null);

  let loads = 0;
  /**
   * Of overlapping loads, the last one asked for wins; and a change made here (setLocal) wins over a load already on its
   * way, which would otherwise undo it for a moment (review of #496).
   */
  async function load(): Promise<void> {
    const turn = ++loads;
    try {
      const list = await api.list();
      if (turn !== loads) return;
      queries.value = list.queries;
      folders.value = list.folders;
      error.value = null;
    } catch (cause) {
      if (turn === loads) error.value = message(cause);
    } finally {
      loaded.value = true;
    }
  }

  /** Sets the lists from a change made here, and drops any load still on its way. */
  function setLocal(next: { queries?: readonly SavedQuery[]; folders?: readonly SavedQueryFolder[] }): void {
    loads++;
    if (next.queries) queries.value = next.queries;
    if (next.folders) folders.value = next.folders;
  }

  /** Runs `change` after applying `optimistic`; puts the old state back if it fails. */
  async function attempt(optimistic: () => void, change: () => Promise<unknown>): Promise<boolean> {
    const before = { queries: queries.value, folders: folders.value };
    optimistic();
    try {
      await change();
      error.value = null;
      return true;
    } catch (cause) {
      setLocal(before);
      error.value = message(cause);
      return false;
    }
  }

  async function moveQuery(id: string, folderId: string | null, index: number): Promise<boolean> {
    const moving = queries.value.find((q) => q.id === id);
    if (!moving) return false;
    const siblings = queries.value
      .filter((q) => q.folderId === folderId && q.id !== id)
      .sort(byOrder)
      .map((q) => q.id);
    siblings.splice(Math.max(0, Math.min(index, siblings.length)), 0, id);
    const position = new Map(siblings.map((qid, order) => [qid, order]));
    const items = queries.value
      .filter((q) => position.has(q.id))
      .filter((q) => q.id === id || q.order !== position.get(q.id))
      .map((q) => ({ id: q.id, folderId, order: position.get(q.id) ?? 0 }));
    return attempt(
      () => {
        setLocal({
          queries: queries.value.map((q) =>
            position.has(q.id) ? { ...q, folderId, order: position.get(q.id) ?? q.order } : q,
          ),
        });
      },
      () => api.move({ items }),
    );
  }

  function isWithin(folderId: string | null, ancestorId: string): boolean {
    const seen = new Set<string>();
    for (let current = folderId; current !== null && !seen.has(current);) {
      if (current === ancestorId) return true;
      seen.add(current);
      current = folders.value.find((f) => f.id === current)?.parentId ?? null;
    }
    return false;
  }

  async function moveFolder(id: string, parentId: string | null): Promise<boolean> {
    const folder = folders.value.find((f) => f.id === id);
    if (!folder || isWithin(parentId, id) || folder.parentId === parentId) return false;
    const order =
      Math.max(-1, ...folders.value.filter((f) => f.parentId === parentId).map((f) => f.order)) + 1;
    const moved = { ...folder, parentId, order };
    return attempt(
      () => {
        setLocal({ folders: folders.value.map((f) => (f.id === id ? moved : f)) });
      },
      () => api.saveFolder({ folder: moved }),
    );
  }

  async function renameQuery(id: string, name: string): Promise<void> {
    const query = queries.value.find((q) => q.id === id);
    if (!query) return;
    const { id: queryId, sql, folderId, connectionId, order } = query;
    const saved = await api.save({ query: { id: queryId, name, sql, folderId, connectionId, order } });
    setLocal({ queries: queries.value.map((q) => (q.id === id ? saved : q)) });
  }

  async function renameFolder(id: string, name: string): Promise<void> {
    const folder = folders.value.find((f) => f.id === id);
    if (!folder) return;
    const saved = await api.saveFolder({ folder: { ...folder, name } });
    setLocal({ folders: folders.value.map((f) => (f.id === id ? saved : f)) });
  }

  async function deleteQuery(id: string): Promise<void> {
    await api.delete({ id });
    setLocal({ queries: queries.value.filter((q) => q.id !== id) });
  }

  async function deleteFolder(id: string): Promise<void> {
    await api.deleteFolder({ id });
    // The core moves the folder's queries and subfolders to its parent.
    await load();
  }

  async function createFolder(name: string, parentId: string | null): Promise<SavedQueryFolder> {
    const order =
      Math.max(-1, ...folders.value.filter((f) => f.parentId === parentId).map((f) => f.order)) + 1;
    const saved = await api.saveFolder({ folder: { name, parentId, order } });
    setLocal({ folders: [...folders.value, saved] });
    return saved;
  }

  return {
    queries,
    folders,
    loaded: readonly(loaded),
    error: readonly(error),
    load,
    moveQuery,
    moveFolder,
    renameQuery,
    renameFolder,
    deleteQuery,
    deleteFolder,
    createFolder,
  };
}
