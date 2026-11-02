import type { AppStore, SavedPathKind } from '../store/types';

// ROB-121: the saved records that hold a path, for each kind of saved-path grant (saved-grants.ts). A grant lasts while
// one of them holds its path; the paths connections and servers held before the grants existed are granted once.

/** A path a saved record holds, as the record has it (`~` and all), and the kind of grant it needs. */
export interface SavedPath {
  kind: SavedPathKind;
  path: string;
}

/**
 * The local folders the window's code tabs target (run-code design §6: `applets.code.data` is `{ tabs: [{ target }] }`,
 * a target `{ kind: 'folder', path }`). The data is the renderer's, so anything else there is skipped.
 */
function codeFolderTargets(data: unknown): string[] {
  const tabs = (data as { tabs?: unknown } | null)?.tabs;
  if (!Array.isArray(tabs)) return [];
  return tabs.flatMap((tab: unknown) => {
    const target = (tab as { target?: { kind?: unknown; path?: unknown } | null } | null)?.target;
    return target?.kind === 'folder' && typeof target.path === 'string' ? [target.path] : [];
  });
}

/**
 * Every path a saved record holds, by the grant kind it needs: connections' SQLite `file` and branch sites' SQLite
 * database (database); their TLS files, SSH hop keys and kubeconfigs, and servers' and their jump hosts' keys (key);
 * Projects' and sites' folders, and the local folders every window's code tabs target (project); the sync target
 * (sync). Records come back from the store's JSON unvalidated, so anything there
 * but a non-empty string is left out.
 */
export function savedPaths(
  store: Pick<AppStore, 'connections' | 'servers' | 'projects' | 'sites' | 'workspace' | 'sync'>,
): SavedPath[] {
  const found: SavedPath[] = [];
  const add = (kind: SavedPathKind, held: unknown): void => {
    if (typeof held === 'string' && held !== '') found.push({ kind, path: held });
  };
  for (const connection of store.connections.list()) {
    add('database', connection.file);
    for (const file of [connection.ssl.caFile, connection.ssl.certFile, connection.ssl.keyFile])
      add('key', file);
    for (const hop of connection.ssh?.hops ?? []) add('key', hop.keyFile);
    // WP 5.19: a Kubernetes tunnel's kubeconfig is chosen like a key.
    if (connection.tunnel?.kind === 'kubernetes') add('key', connection.tunnel.kubeconfig);
  }
  for (const server of store.servers.list()) {
    add('key', server.keyPath);
    for (const hop of server.jumpHosts) add('key', hop.keyFile);
  }
  for (const project of store.projects.list()) add('project', project.rootPath);
  // Local sites design §4.4: a site's folder was chosen for it (or is a Project's). §9.1: the SQLite file a branch run
  // made in its worktree is granted for the database applet while the branch site holds it.
  for (const site of store.sites.list()) {
    add('project', site.rootPath);
    add('database', site.branch?.database?.file);
  }
  // A window saved before applets had parts of their own has no `applets`.
  for (const windowId of store.workspace.listWindows())
    for (const folder of codeFolderTargets(store.workspace.load(windowId)?.applets?.['code']?.data))
      add('project', folder);
  // WP 5.20 plan §3.2.4: the sync folder or repository, while sync is configured.
  add('sync', store.sync.config.get()?.path);
  return found;
}
