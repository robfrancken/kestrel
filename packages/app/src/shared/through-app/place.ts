import type { ActiveProject, ConnectionInfo, ObjectRef } from '@suite/contracts';
import { reactive } from 'vue';

import type { CoreClient } from '#app/shell/types';
import { modelClass } from './php';

// Workflows #3 and #4 (suite principles §5.3) run a row through the app of the window's Project environment: a Laravel
// app (detected from its folder) whose environment links the row's connection, so the scratchpad's database is the
// one the row came from. Menus are built when they open, so the answer is cached per core, and forgotten whenever a
// Project changes (its links included).

/** Why a row can't go through the app: no Project in the window, not a Laravel app, or not this connection's. */
export type PlaceBlock = 'noProject' | 'notLaravel' | 'notLinked';

type Core = Pick<CoreClient, 'projects' | 'on'>;

/** Why rows of `connectionId` can't go through the app of `place`, or null when they can. */
export async function placeBlock(
  core: Pick<CoreClient, 'projects'>,
  place: ActiveProject | null,
  connectionId: string,
): Promise<PlaceBlock | null> {
  if (place === null) return 'noProject';
  const resolved = await core.projects.resolve(place).catch(() => null);
  if (resolved === null) return 'noProject';
  if (!resolved.project.detected.laravel) return 'notLaravel';
  const linked = resolved.links.some(
    (link) => link.applet === 'database' && link.kind === 'connection' && link.targetId === connectionId,
  );
  return linked ? null : 'notLinked';
}

/**
 * Why a table's rows can't go through the app's models: the table isn't in the database and schema the connection reads
 * by default (the app's models read its default database, so a row of `tenant_b.users` would load another row), or its
 * name makes no model class name.
 */
export type TableBlock = 'otherDatabase' | 'noModel';

/** Why `table` can't go through the app's models, or null when it can. `info`: its connection's, while open. */
export function tableBlock(
  table: Pick<ObjectRef, 'database' | 'schema' | 'name'>,
  info: Pick<ConnectionInfo, 'currentDatabase' | 'currentSchema'> | undefined,
): TableBlock | null {
  if (info === undefined || table.database !== info.currentDatabase || table.schema !== info.currentSchema)
    return 'otherDatabase';
  return modelClass(table.name) === null ? 'noModel' : null;
}

interface Cache {
  /** Reactive: the answers. */
  entries: Map<string, PlaceBlock | null>;
  /** Not reactive, so a computed that asks doesn't write what it reads: the answers on their way. */
  asking: Set<string>;
  /** Bumped when a Project changes, so an answer asked for before then is dropped. */
  generation: number;
}

const caches = new WeakMap<object, Cache>();

function cacheOf(core: Core): Cache {
  let cache = caches.get(core);
  if (!cache) {
    const created: Cache = { entries: reactive(new Map()), asking: new Set(), generation: 0 };
    core.on('projects.changed', () => {
      created.generation++;
      created.asking.clear();
      created.entries.clear();
    });
    caches.set(core, created);
    cache = created;
  }
  return cache;
}

/**
 * placeBlock from the cache, for a menu or a button: 'checking' the first time (and after a Project changed), while it
 * asks the core. Reactive, so a button's state follows.
 */
export function knownBlock(
  core: Core,
  place: ActiveProject | null,
  connectionId: string,
): PlaceBlock | null | 'checking' {
  if (place === null) return 'noProject';
  const cache = cacheOf(core);
  const key = JSON.stringify([place.projectId, place.environmentKey, connectionId]);
  const known = cache.entries.get(key);
  if (known !== undefined) return known;
  if (!cache.asking.has(key)) {
    cache.asking.add(key);
    const asked = cache.generation;
    void placeBlock(core, place, connectionId).then((block) => {
      if (cache.generation !== asked) return;
      cache.asking.delete(key);
      cache.entries.set(key, block);
    });
  }
  return 'checking';
}
