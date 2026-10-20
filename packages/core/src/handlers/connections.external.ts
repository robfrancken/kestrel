import {
  suiteError,
  type ConnectionDraft,
  type ConnectionGroup,
  type ExternalSource,
  type SecretKey,
} from '@suite/contracts';
import { v7 as uuidv7 } from 'uuid';

import { pathGrantsOf } from '../files';
import { parseKey, uniqueName } from '../importers/common';
import { importEnvironment } from '../importers/paths';
import { detectSources, IMPORTERS, readSource } from '../importers/registry';
import type { ImportedSecrets } from '../importers/types';
import { defineHandlers, type HandlerContext } from '../server/handlers';
import type { CoreServices } from '../services';
import type { AppStore } from '../store/types';
import connectionsStore from './connections.store';

// connections.external.* (spec 02 §5.4, WP 2.8): import other apps' saved connections. Parsing happens here, locally;
// source files are only read. Secrets read with the user's opt-in stay in this process: `read` keeps them by
// candidate key and `import` encrypts them through the SecretBroker (via connections.save); the window never sees them.

/**
 * Per core instance: the keys the latest read of each source handed out, with where each candidate pointed, and the
 * secrets read with the user's opt-in. Import accepts only those keys, and applies a read secret only while the draft
 * still points where it was read from, so an edited draft can't send a password to another host.
 */
interface ReadState {
  issued: Map<string, string>;
  secrets: ImportedSecrets;
}

const readStates = new WeakMap<CoreServices, ReadState>();

function stateOf(services: CoreServices): ReadState {
  let state = readStates.get(services);
  if (!state) readStates.set(services, (state = { issued: new Map(), secrets: new Map() }));
  return state;
}

/** Where a draft connects: what a read secret is bound to. */
const destination = (draft: ConnectionDraft): string =>
  JSON.stringify([
    draft.engine,
    draft.host,
    draft.port,
    draft.socketPath,
    draft.file,
    draft.ssh?.hops.map((h) => [h.alias, h.host, h.port]) ?? null,
  ]);

const isSource = (value: string): value is ExternalSource => Object.hasOwn(IMPORTERS, value);

async function read(
  services: CoreServices,
  source: ExternalSource,
  file: string | undefined,
  includeSecrets: boolean,
) {
  const result = await readSource(importEnvironment(), source, file, includeSecrets);
  // Startup SQL, a pre-connect command, a cloud tunnel and cloud sign-in are never imported from another app
  // (database 1.x §7.3; tunnel and auth: WP 4.1, E16).
  for (const candidate of result.candidates) {
    delete candidate.draft.startupSql;
    delete candidate.draft.preConnect;
    delete candidate.draft.tunnel;
    delete candidate.draft.auth;
  }
  const { issued, secrets } = stateOf(services);
  for (const map of [issued, secrets])
    for (const key of map.keys()) if (parseKey(key).source === source) map.delete(key);
  for (const candidate of result.candidates) issued.set(candidate.key, destination(candidate.draft));
  for (const [key, value] of result.secrets) secrets.set(key, value);
  return { candidates: result.candidates };
}

/** Finds or creates the groups an import lands in, and removes the ones it created but left empty. */
class GroupPlacer {
  private readonly created = new Set<string>();
  private readonly roots = new Map<ExternalSource, string>();

  constructor(
    private readonly store: AppStore,
    private readonly groupId: string | null,
  ) {}

  /** The group for a candidate of `source` in `folders`: a folder path below the source's group. */
  place(source: ExternalSource, folders: readonly string[]): string {
    let parentId = this.root(source);
    for (const name of folders) {
      const same = this.store.groups.list().find((g) => g.name === name && g.parentId === parentId);
      parentId = same?.id ?? this.create(name, parentId);
    }
    return parentId;
  }

  /** Deletes the groups this import created that hold nothing. Children go first. */
  cleanUp(): void {
    for (const id of [...this.created].reverse()) {
      const used =
        this.store.connections.list().some((c) => c.groupId === id) ||
        this.store.groups.list().some((g) => g.parentId === id);
      if (!used) this.store.groups.delete(id, null);
    }
  }

  private root(source: ExternalSource): string {
    if (this.groupId !== null) return this.groupId;
    const existing = this.roots.get(source);
    if (existing !== undefined) return existing;
    const taken = new Set(this.store.groups.list().flatMap((g) => (g.parentId === null ? [g.name] : [])));
    const id = this.create(uniqueName(taken, IMPORTERS[source].label), null);
    this.roots.set(source, id);
    return id;
  }

  private create(name: string, parentId: string | null): string {
    const siblings = this.store.groups.list().filter((g) => g.parentId === parentId);
    const group: ConnectionGroup = {
      id: uuidv7(),
      name,
      parentId,
      order: Math.max(-1, ...siblings.map((g) => g.order)) + 1,
      collapsed: false,
    };
    this.store.groups.save(group);
    this.created.add(group.id);
    return group.id;
  }
}

const save = connectionsStore['connections.save'];

async function importItems(
  ctx: HandlerContext,
  items: { key: string; draft: ConnectionDraft }[],
  groupId: string | null,
): Promise<{ imported: string[]; skipped: { key: string; reason: string }[] }> {
  const { store } = ctx.services;
  if (groupId !== null && !store.groups.list().some((g) => g.id === groupId))
    throw suiteError('INVALID_INPUT', `Group ${groupId} not found`);
  if (!save) throw suiteError('INTERNAL', 'connections.save is not available');

  const { issued, secrets: pending } = stateOf(ctx.services);
  const placer = new GroupPlacer(store, groupId);
  const taken = new Set(store.connections.list().map((c) => c.name));
  const supported = new Set(ctx.services.drivers.list().map((d) => d.engine));
  const imported: string[] = [];
  const skipped: { key: string; reason: string }[] = [];
  try {
    for (const { key, draft } of items) {
      const { source, folders } = parseKey(key);
      if (!isSource(source) || !issued.has(key)) {
        skipped.push({ key, reason: 'This connection was not read from another app' });
        continue;
      }
      if (!supported.has(draft.engine)) {
        skipped.push({ key, reason: `${draft.engine} connections are not supported` });
        continue;
      }
      // A new connection always: never an id or order from the window.
      const { secrets: typed, ...fields } = draft;
      delete fields.id;
      delete fields.order;
      // Nor from the window: whatever the draft carries (database 1.x §7.3; tunnel and auth: WP 4.1).
      delete fields.startupSql;
      delete fields.preConnect;
      delete fields.tunnel;
      delete fields.auth;
      const read = issued.get(key) === destination(draft) ? pending.get(key) : undefined;
      const secrets: Partial<Record<SecretKey, string | null>> = { ...read, ...typed };
      const name = uniqueName(taken, fields.name);
      try {
        const saved = await save(
          { draft: { ...fields, name, groupId: placer.place(source, folders), secrets } },
          ctx,
        );
        taken.add(name);
        pending.delete(key);
        imported.push(saved.id);
      } catch (error) {
        skipped.push({ key, reason: (error as Error).message });
      }
    }
  } finally {
    placer.cleanUp();
  }
  return { imported, skipped };
}

export default defineHandlers({
  'connections.external.detect': async () => ({ sources: await detectSources(importEnvironment()) }),
  // Without a path the core reads the tool's own location it found; a path is the open dialog's file (ROB-99), chosen
  // to import connections from (ROB-121).
  'connections.external.read': async ({ source, path, includeSecrets }, { services }) =>
    read(
      services,
      source,
      path === undefined ? undefined : await pathGrantsOf(services).require(path, 'import'),
      includeSecrets,
    ),
  'connections.external.import': ({ items, groupId }, ctx) => importItems(ctx, items, groupId),
});
