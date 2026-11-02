import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

import {
  ConnectionConfigSchema,
  ConnectionGroupSchema,
  suiteError,
  type ConnectionConfig,
  type ConnectionDraft,
  type ConnectionGroup,
  type SecretKey,
} from '@suite/contracts';
import type { DriverDescriptor } from '@suite/driver-api';
import { startupProblems } from '@suite/sql-tools';
import { v7 as uuidv7 } from 'uuid';

import { pathGrantsOf } from '../files';
import { uniqueName } from '../importers/common';
import { readSourceFile } from '../importers/source-file';
import { removeTargetLinks } from '../projects/service';
import { preConnectProblems } from '../runtime/pre-connect';
import { egressOf, runtimeInternals } from '../runtime/internals';
import { engineDialect } from '../runtime/safety';
import { refuseCloudConflict } from '../runtime/connection-manager';
import { refuseCloudProblems } from '../tunnels/validate';
import { defineHandlers, type HandlerContext } from '../server/handlers';
import type { CoreServices } from '../services';
import type { AppStore } from '../store/types';

// connections.* stored-config methods (spec 02 §5.4); the runtime ones are WP 1.6's. Secret values are write-only:
// they are encrypted through the SecretBroker and only their ciphertext is stored (spec 01 §4.7).

const EXPORT_FORMAT = 'suite-connections';
const EXPORT_VERSION = 1;

type StoredConnection = Omit<ConnectionConfig, 'storedSecrets'>;

/** A shallow copy of `value` without `keys`. */
function omit<T extends object, K extends keyof T>(value: T, ...keys: K[]): Omit<T, K> {
  const copy = { ...value };
  for (const key of keys) delete copy[key];
  return copy;
}

function connection(store: AppStore, id: string): ConnectionConfig {
  const found = store.connections.get(id);
  if (!found) throw suiteError('NOT_FOUND', `Connection ${id} not found`);
  return found;
}

const nextOrder = (store: AppStore, groupId: string | null): number =>
  Math.max(-1, ...store.connections.list().flatMap((c) => (c.groupId === groupId ? [c.order] : []))) + 1;

/** Whether new secrets should default to 'ask': the backend is weak (spec 01 §4.7). Unknown counts as not weak. */
async function secretStorageWeak(services: CoreServices): Promise<boolean> {
  try {
    return (await services.main.main.secrets.status()).weak;
  } catch {
    return false;
  }
}

/** Ends a connection's egress rules once nothing open still works on them (hand-built test services have none). */
function forgetEndpoint(services: CoreServices, id: string): void {
  if (egressOf(services)) runtimeInternals(services).connections.forgetEndpoint(id);
}

/** Whether a saved connection now reaches a different host: its egress rule no longer fits. */
const endpointChanged = (
  before: Pick<ConnectionConfig, 'host' | 'port' | 'socketPath' | 'ssh'>,
  after: Pick<ConnectionConfig, 'host' | 'port' | 'socketPath' | 'ssh'>,
): boolean =>
  before.host !== after.host ||
  before.port !== after.port ||
  before.socketPath !== after.socketPath ||
  JSON.stringify(before.ssh) !== JSON.stringify(after.ssh);

/**
 * Refuses startup SQL that does more than change session settings or read, and a pre-connect command that breaks the
 * rules (database 1.x §7.3), before anything is encrypted or stored.
 */
function validateRunnable(services: CoreServices, draft: ConnectionDraft): void {
  refuseCloudConflict(draft);
  refuseCloudProblems(draft);
  if (draft.startupSql?.trim()) {
    const problems = startupProblems(draft.startupSql, engineDialect(services.drivers, draft.engine));
    if (problems.length > 0)
      throw suiteError('INVALID_INPUT', 'Startup SQL may only change session settings or read', {
        data: { field: 'startupSql', problems },
      });
  }
  if (draft.preConnect) {
    const problems = preConnectProblems(draft.preConnect, process.platform);
    const first = problems[0];
    if (first)
      throw suiteError(
        'INVALID_INPUT',
        `The pre-connect command isn't valid (${first.field}: ${first.reason})`,
        {
          data: { field: first.field, problems },
        },
      );
  }
}

/** Creates or updates a connection from a draft (`connections.save`). Nothing is written until encryption succeeded. */
async function saveDraft(services: CoreServices, draft: ConnectionDraft): Promise<ConnectionConfig> {
  const { store } = services;
  if (!services.drivers.list().some((d) => d.engine === draft.engine))
    throw suiteError('INVALID_INPUT', `No driver for engine "${draft.engine}"`);
  const existing = draft.id === undefined ? null : connection(store, draft.id);
  if (draft.groupId !== null && !store.groups.list().some((g) => g.id === draft.groupId))
    throw suiteError('INVALID_INPUT', `Group ${draft.groupId} not found`);
  validateRunnable(services, draft);

  const { secrets = {}, order } = draft;
  const fields = omit(draft, 'secrets', 'id', 'order');
  const policy = { ...fields.secretPolicy };
  const writes = Object.entries(secrets) as [SecretKey, string | null][];
  const provided = writes.flatMap(([key, value]) => (value === null ? [] : [{ key, value }]));
  if (provided.some(({ key }) => policy[key] === undefined) && (await secretStorageWeak(services))) {
    for (const { key } of provided) policy[key] ??= 'ask';
  }
  const ciphertexts: [SecretKey, { ciphertext: string; backend: string }][] = [];
  for (const { key, value } of provided) {
    if (policy[key] !== 'ask') ciphertexts.push([key, await services.secrets.encrypt(value)]);
  }

  const now = new Date().toISOString();
  const config: StoredConnection = {
    ...fields,
    secretPolicy: policy,
    id: existing?.id ?? uuidv7(),
    order: order ?? existing?.order ?? nextOrder(store, draft.groupId),
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
    lastUsedAt: existing?.lastUsedAt ?? null,
  };
  store.connections.save(config);
  // A new endpoint needs its own rule, registered when it next connects (suite principles §3.2).
  if (existing && endpointChanged(existing, config)) forgetEndpoint(services, config.id);
  for (const [key, value] of writes) if (value === null) store.secrets.set(config.id, key, null);
  for (const [key, value] of ciphertexts) store.secrets.set(config.id, key, value);
  // A secret whose policy is 'ask' is never stored.
  for (const key of store.secrets.keys(config.id))
    if (policy[key] === 'ask') store.secrets.set(config.id, key, null);
  return connection(store, config.id);
}

/** The driver for a URL's scheme, or for a file path's extension. */
function parseUrl(services: CoreServices, url: string): ReturnType<DriverDescriptor['parseUrl']> {
  const text = url.trim();
  const drivers = services.drivers.list();
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(text)?.[1]?.toLowerCase();
  const extension = /\.([^./\\]+)$/.exec(text)?.[1]?.toLowerCase();
  const info =
    scheme === undefined
      ? drivers.find((d) => extension !== undefined && d.fileExtensions.includes(extension))
      : drivers.find((d) => d.urlSchemes.includes(scheme));
  if (!info)
    throw suiteError(
      'INVALID_INPUT',
      scheme === undefined
        ? 'That is not a connection URL or a database file'
        : `${scheme}:// URLs are not supported`,
    );
  // None is ever set from a URL, whatever a driver returns (database 1.x §7.3, E16; tunnel and auth: WP 4.1). The
  // draft names the engine the URL routed to, whatever the driver set (WP 5.1: an external driver sets none).
  const parsed = services.drivers.get(info.engine).parseUrl(text);
  return {
    ...parsed,
    draft: { ...omit(parsed.draft, 'startupSql', 'preConnect', 'tunnel', 'auth'), engine: info.engine },
  };
}

interface ExportFile {
  format: typeof EXPORT_FORMAT;
  version: typeof EXPORT_VERSION;
  groups: ConnectionGroup[];
  connections: StoredConnection[];
}

async function exportFile(store: AppStore, ids: string[], filePath: string): Promise<{ count: number }> {
  const connections = ids.map((id) =>
    omit(connection(store, id), 'storedSecrets', 'startupSql', 'preConnect', 'tunnel', 'auth'),
  );
  // The exported connections' groups and their ancestors, so the tree can be rebuilt on import.
  const groups = new Map(store.groups.list().map((g) => [g.id, g]));
  const wanted = new Map<string, ConnectionGroup>();
  for (let id of connections.map((c) => c.groupId)) {
    while (id !== null && !wanted.has(id)) {
      const group = groups.get(id);
      if (!group) break;
      wanted.set(id, group);
      id = group.parentId;
    }
  }
  const file: ExportFile = {
    format: EXPORT_FORMAT,
    version: EXPORT_VERSION,
    groups: [...wanted.values()],
    connections,
  };
  try {
    await mkdir(path.dirname(filePath), { recursive: true });
    await writeFile(filePath, `${JSON.stringify(file, null, 2)}\n`);
  } catch (error) {
    throw suiteError('IO_ERROR', `Could not write ${filePath}`, { detail: (error as Error).message });
  }
  return { count: connections.length };
}

/**
 * Reads the chosen file as the importers read another app's (fix/test-secret-endpoint): capped at
 * SETTINGS_FILE_MAX_BYTES, in a reader thread with a deadline. NOT_FOUND, INVALID_INPUT (too large), TIMEOUT or
 * IO_ERROR before it is parsed.
 */
async function readExportFile(filePath: string): Promise<{ groups: unknown[]; connections: unknown[] }> {
  const text = (await readSourceFile(filePath)).toString('utf8');
  let parsed: { format?: unknown; version?: unknown; groups?: unknown; connections?: unknown };
  try {
    parsed = JSON.parse(text) as typeof parsed;
  } catch {
    throw suiteError('INVALID_INPUT', 'Not a connections file');
  }
  if (parsed?.format !== EXPORT_FORMAT || !Array.isArray(parsed.connections))
    throw suiteError('INVALID_INPUT', 'Not a connections file');
  if (parsed.version !== EXPORT_VERSION)
    throw suiteError('INVALID_INPUT', `Connections file version ${String(parsed.version)} is not supported`);
  return { groups: Array.isArray(parsed.groups) ? parsed.groups : [], connections: parsed.connections };
}

/** Recreates the file's groups under new ids, reusing a group with the same name under the same parent. */
function importGroups(store: AppStore, raw: unknown[]): Map<string, string> {
  const groups = raw.flatMap((g) => {
    const parsed = ConnectionGroupSchema.safeParse(g);
    return parsed.success ? [parsed.data] : [];
  });
  const mapped = new Map<string, string>();
  const place = (group: ConnectionGroup, seen: Set<string>): string | null => {
    const done = mapped.get(group.id);
    if (done !== undefined) return done;
    if (seen.has(group.id)) return null; // a cycle in the file: break it at the top
    seen.add(group.id);
    const parentInFile = groups.find((g) => g.id === group.parentId);
    const parentId = parentInFile ? place(parentInFile, seen) : null;
    const same = store.groups.list().find((g) => g.name === group.name && g.parentId === parentId);
    const id = same?.id ?? store.groups.save({ ...group, id: uuidv7(), parentId }).id;
    mapped.set(group.id, id);
    return id;
  };
  for (const group of groups) place(group, new Set());
  return mapped;
}

async function importFile(
  services: CoreServices,
  filePath: string,
): Promise<{ imported: string[]; skipped: { name: string; reason: string }[] }> {
  const { store } = services;
  const file = await readExportFile(filePath);
  const groupIds = importGroups(store, file.groups);
  const taken = new Set(store.connections.list().map((c) => c.name));
  const imported: string[] = [];
  const skipped: { name: string; reason: string }[] = [];
  for (const raw of file.connections) {
    const parsed = ConnectionConfigSchema.omit({ storedSecrets: true }).safeParse(raw);
    if (!parsed.success) {
      const name = (raw as { name?: unknown } | null)?.name;
      skipped.push({ name: typeof name === 'string' ? name : '?', reason: 'Unreadable entry' });
      continue;
    }
    // No startup SQL, pre-connect command, cloud tunnel or cloud sign-in is importable, whatever the file says
    // (database 1.x §7.3; tunnel and auth: WP 4.1).
    const fields = omit(
      parsed.data,
      'id',
      'order',
      'createdAt',
      'updatedAt',
      'lastUsedAt',
      'startupSql',
      'preConnect',
      'tunnel',
      'auth',
    );
    const name = uniqueName(taken, fields.name);
    try {
      const saved = await saveDraft(services, {
        ...fields,
        name,
        groupId: fields.groupId === null ? null : (groupIds.get(fields.groupId) ?? null),
      });
      taken.add(name);
      imported.push(saved.id);
    } catch (error) {
      skipped.push({ name: fields.name, reason: (error as Error).message });
    }
  }
  return { imported, skipped };
}

async function deleteConnection({ services, origin }: HandlerContext, id: string): Promise<void> {
  connection(services.store, id);
  if (services.connections.info(id) !== null) await services.connections.close(id, origin);
  // Its egress rules end once no other window works on it, and its ledger rows stay, no longer allowed (suite
  // principles §3.4); its secrets go with it (foreign key cascade); its Project links are dropped (suite integration
  // design §3.4).
  forgetEndpoint(services, id);
  services.store.connections.delete(id);
  removeTargetLinks(services, 'database', 'connection', id);
}

function duplicate(store: AppStore, id: string): ConnectionConfig {
  const source = omit(connection(store, id), 'storedSecrets');
  const now = new Date().toISOString();
  const copy: StoredConnection = {
    ...source,
    id: uuidv7(),
    name: `${source.name} copy`,
    order: nextOrder(store, source.groupId),
    createdAt: now,
    updatedAt: now,
    lastUsedAt: null,
  };
  store.connections.save(copy);
  store.secrets.copy(source.id, copy.id);
  return connection(store, copy.id);
}

export default defineHandlers({
  'connections.list': (_params, { services: { store } }) => ({
    connections: store.connections.list(),
    groups: store.groups.list(),
  }),
  'connections.get': ({ id }, { services }) => connection(services.store, id),
  'connections.save': ({ draft }, { services }) => saveDraft(services, draft),
  'connections.delete': ({ id }, ctx) => deleteConnection(ctx, id),
  'connections.duplicate': ({ id }, { services }) => duplicate(services.store, id),
  'connections.move': ({ items }, { services }) => services.store.connections.move(items),
  'connections.parseUrl': ({ url }, { services }) => parseUrl(services, url),
  // The save dialog's path and the open dialog's file only (ROB-99), chosen to import connections from (ROB-121).
  'connections.exportFile': async ({ ids, filePath }, { services }) =>
    exportFile(services.store, ids, await pathGrantsOf(services).require(filePath, 'write')),
  'connections.importFile': async ({ filePath }, { services }) =>
    importFile(services, await pathGrantsOf(services).require(filePath, 'import')),
});
