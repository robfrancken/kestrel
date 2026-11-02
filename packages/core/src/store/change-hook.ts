import type { AppStore, StoreChange } from './types';

// WP 5.20 plan §3.8: one change hook for the store, so every writer of connections, groups, their secrets, saved
// queries, their folders and settings is heard (a window, an import, sync itself, a password remembered while
// connecting) without each caller remembering to announce it. Both stores return through here, so they can't differ.

type Inner = Omit<AppStore, 'onChange'>;

/** The writes that fire, by repository and method; everything else (reads, `connections.touch`) doesn't. */
const WRITES = {
  connections: { save: 'connections', delete: 'connections', move: 'connections' },
  groups: { save: 'groups', delete: 'groups', reorder: 'groups' },
  secrets: { set: 'secrets', deleteAll: 'secrets', copy: 'secrets' },
  savedQueries: {
    save: 'savedQueries',
    delete: 'savedQueries',
    move: 'savedQueries',
    saveFolder: 'savedQueryFolders',
    deleteFolder: 'savedQueryFolders',
  },
  settings: { set: 'settings', reset: 'settings' },
} as const satisfies { [R in keyof Inner]?: { [M in keyof Inner[R]]?: StoreChange } };

type Watched = keyof typeof WRITES;

export function withChangeHook(store: Inner): AppStore {
  const listeners = new Set<(what: StoreChange) => void>();
  const fire = (what: StoreChange): void => {
    for (const listener of [...listeners]) {
      try {
        listener(what);
      } catch {
        // A listener's failure is its own: the write has happened, and the other listeners still hear of it.
      }
    }
  };
  const wrap = <R extends Watched>(name: R): Inner[R] => {
    const repo = store[name];
    const methods: Record<string, StoreChange> = WRITES[name];
    const wrapped = { ...repo } as Record<string, unknown>;
    for (const [method, what] of Object.entries(methods)) {
      const original = (repo as Record<string, (...args: unknown[]) => unknown>)[method]!.bind(repo);
      wrapped[method] = (...args: unknown[]) => {
        const result = original(...args);
        fire(what);
        return result;
      };
    }
    return wrapped as Inner[R];
  };
  return {
    ...store,
    connections: wrap('connections'),
    groups: wrap('groups'),
    secrets: wrap('secrets'),
    savedQueries: wrap('savedQueries'),
    settings: wrap('settings'),
    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
