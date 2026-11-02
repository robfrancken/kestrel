import { PluginClaimsSchema, PluginPublisherSchema } from '@suite/contracts';

import type {
  PluginInstallRecord,
  PluginInstalls,
  PluginRegistryCache,
  PluginRegistryCacheRow,
} from '../types';
import { fromJson, toJson, type RepoContext } from './context';

// WP 5.2 plan §3.11: the plugin manager's install records and its one cached registry list. A record's publisher and
// claims are JSON, checked against the contract's schemas when read back: a row that doesn't parse (an older app's, or
// one edited by hand) is skipped, as if the version had no record, so it never runs.

interface InstallRow {
  driver_id: string;
  version: string;
  manifest_sha256: string;
  archive_sha256: string;
  source: 'registry' | 'file';
  key_id: string | null;
  publisher: string | null;
  claims: string;
  installed_at: string;
}

interface CacheRow {
  url: string;
  registry_bytes: Buffer;
  key_id: string;
  sequence: number;
  fetched_at: string;
}

const parsedJson = (text: string): unknown => {
  try {
    return fromJson<unknown>(text);
  } catch {
    return undefined;
  }
};

/** The record a row holds, or null when its publisher or claims don't parse. */
function fromInstallRow(row: InstallRow): PluginInstallRecord | null {
  const claims = PluginClaimsSchema.safeParse(parsedJson(row.claims));
  const rawPublisher = row.publisher === null ? null : parsedJson(row.publisher);
  const publisher = rawPublisher === null ? null : PluginPublisherSchema.safeParse(rawPublisher);
  // Kept beside the publisher in its JSON (review of #525, L2): no column of its own.
  const githubId = (rawPublisher as { githubId?: unknown } | null)?.githubId;
  if (!claims.success || (publisher !== null && !publisher.success)) return null;
  return {
    driverId: row.driver_id,
    version: row.version,
    manifestSha256: row.manifest_sha256,
    archiveSha256: row.archive_sha256,
    source: row.source,
    keyId: row.key_id,
    publisher: publisher === null ? null : publisher.data,
    ...(typeof githubId === 'number' ? { publisherGithubId: githubId } : {}),
    claims: claims.data,
    installedAt: row.installed_at,
  };
}

const fromCacheRow = (row: CacheRow): PluginRegistryCacheRow => ({
  url: row.url,
  registryBytes: new Uint8Array(row.registry_bytes),
  keyId: row.key_id,
  sequence: row.sequence,
  fetchedAt: row.fetched_at,
});

/** WP 5.2 plan §3.11: installed driver versions, by driver id and version. */
export function createPluginInstallsRepo({ db, open }: RepoContext): PluginInstalls {
  const selectAll = db.prepare<[], InstallRow>('SELECT * FROM plugin_installs ORDER BY driver_id, version');
  const selectOne = db.prepare<[string, string], InstallRow>(
    'SELECT * FROM plugin_installs WHERE driver_id = ? AND version = ?',
  );
  const upsert = db.prepare<
    [string, string, string, string, string, string | null, string | null, string, string]
  >(
    `INSERT INTO plugin_installs
       (driver_id, version, manifest_sha256, archive_sha256, source, key_id, publisher, claims, installed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (driver_id, version) DO UPDATE SET manifest_sha256 = excluded.manifest_sha256,
       archive_sha256 = excluded.archive_sha256, source = excluded.source, key_id = excluded.key_id,
       publisher = excluded.publisher, claims = excluded.claims, installed_at = excluded.installed_at`,
  );
  const deleteOne = db.prepare<[string, string]>(
    'DELETE FROM plugin_installs WHERE driver_id = ? AND version = ?',
  );
  const deleteDriver = db.prepare<[string]>('DELETE FROM plugin_installs WHERE driver_id = ?');

  return {
    list() {
      open();
      return selectAll.all().flatMap((row) => fromInstallRow(row) ?? []);
    },
    get(driverId, version) {
      open();
      const row = selectOne.get(driverId, version);
      return row ? fromInstallRow(row) : null;
    },
    put(record) {
      open();
      upsert.run(
        record.driverId,
        record.version,
        record.manifestSha256,
        record.archiveSha256,
        record.source,
        record.keyId,
        record.publisher === null
          ? null
          : toJson({
              ...record.publisher,
              ...(record.publisherGithubId == null ? {} : { githubId: record.publisherGithubId }),
            }),
        toJson(record.claims),
        record.installedAt,
      );
    },
    delete(driverId, version) {
      open();
      deleteOne.run(driverId, version);
    },
    deleteDriver(driverId) {
      open();
      deleteDriver.run(driverId);
    },
  };
}

/** WP 5.2 plan §3.11: the one cached registry list (id 1); SQLite's CHECK keeps its sequence within 1 to 2^31. */
export function createPluginRegistryCacheRepo({ db, open }: RepoContext): PluginRegistryCache {
  const select = db.prepare<[], CacheRow>(
    'SELECT url, registry_bytes, key_id, sequence, fetched_at FROM plugin_registry_cache WHERE id = 1',
  );
  const replace = db.prepare<[string, Buffer, string, number, string]>(
    `INSERT OR REPLACE INTO plugin_registry_cache (id, url, registry_bytes, key_id, sequence, fetched_at)
     VALUES (1, ?, ?, ?, ?, ?)`,
  );
  const deleteAll = db.prepare('DELETE FROM plugin_registry_cache');

  return {
    get() {
      open();
      const row = select.get();
      return row ? fromCacheRow(row) : null;
    },
    put(row) {
      open();
      replace.run(row.url, Buffer.from(row.registryBytes), row.keyId, row.sequence, row.fetchedAt);
    },
    clear() {
      open();
      deleteAll.run();
    },
  };
}
