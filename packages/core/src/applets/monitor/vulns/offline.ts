import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';

import { isSuiteError, MONITOR_FEED_HOSTS, suiteError } from '@suite/contracts';
import yauzl from 'yauzl';

import type { FeedsCache } from './cache';
import { feedOff, type FeedDownload } from './feeds';
import { OsvRecordSchema, type OsvRecord } from './osv/schema';

// Offline mode (monitor applet design §4.6, D9): instead of asking OSV's API, download each ecosystem's all.zip from
// osv-vulnerabilities.storage.googleapis.com, at most daily, and match here: nothing about the inventory leaves the
// computer. A dump is streamed to <dataDir>/monitor/osv/<dump>.zip under a byte cap and moved into place once whole;
// then each record is read (each at most 1 MiB, parsed with the schema) and indexed by the packages it names, in
// feeds.db. Matching reads only the records the index names for a package. The dump names are a fixed list, so no text
// from outside reaches a URL or a path.

const DUMPS_HOST = MONITOR_FEED_HOSTS.osvDumps;
export const DUMP_TTL_MS = 24 * 3_600_000;
/** A dump no scan needed for a week (its ecosystem left every server and Project) is removed. */
export const DUMP_KEEP_MS = 7 * 24 * 3_600_000;
const DUMP_MAX_BYTES = 2 * 1024 * 1024 * 1024;
const ENTRY_MAX_BYTES = 1024 * 1024;
const ENTRIES_MAX = 3_000_000;
/**
 * The rows a dump's index may hold: (ecosystem, name, id) for each package a record names. OSV's largest dumps hold a
 * few hundred thousand; past this, the dump is refused whole rather than filling memory (security review of #834).
 */
export const INDEX_ROWS_MAX = 1_500_000;
/** Records read between yields, so the core stays responsive while a dump is indexed. */
const YIELD_EVERY = 200;

/** Each dump by its ecosystem's name in OSV, with its file name here. */
const DUMP_FILES: Readonly<Record<string, string>> = {
  Debian: 'debian',
  Ubuntu: 'ubuntu',
  AlmaLinux: 'almalinux',
  'Rocky Linux': 'rocky-linux',
  'Red Hat': 'red-hat',
  Packagist: 'packagist',
  npm: 'npm',
  PyPI: 'pypi',
  RubyGems: 'rubygems',
  Go: 'go',
  'crates.io': 'crates-io',
};

/** The dump that holds an ecosystem's records (`Ubuntu:24.04:LTS` is in `Ubuntu`); null for one with none. */
export function dumpOf(ecosystem: string): string | null {
  const base = ecosystem.split(':')[0] ?? '';
  return Object.hasOwn(DUMP_FILES, base) ? base : null;
}

export interface DumpsDeps {
  download: FeedDownload;
  cache: FeedsCache;
  dataDir: string;
  now: () => number;
  yieldTo: () => Promise<void>;
  /** Offline matching is on: checked as each piece of a dump arrives, so turning it off stops a download. */
  enabled: () => boolean;
  /** INDEX_ROWS_MAX, smaller in tests. */
  rowsMax?: number;
}

export interface Dumps {
  /** Downloads and indexes each of `dumps` not read within DUMP_TTL_MS (all of them with `force`). */
  ensure(dumps: readonly string[], signal: AbortSignal, force?: boolean): Promise<void>;
  /**
   * Retention (security review of #834): with offline matching off, every dump and its index go; on, those no scan
   * needed within DUMP_KEEP_MS. A dump being downloaded is left alone.
   */
  prune(offline: boolean): Promise<void>;
  /** The records of `ids` from the dump's file. */
  records(dump: string, ids: ReadonlySet<string>, signal: AbortSignal): Promise<OsvRecord[]>;
}

const fileOf = (dataDir: string, dump: string): string =>
  path.join(dataDir, 'monitor', 'osv', `${DUMP_FILES[dump]}.zip`);

const unreadable = () => suiteError('IO_ERROR', `The data from ${DUMPS_HOST} couldn't be read`);

async function openZip(file: string): Promise<yauzl.ZipFile> {
  let zip: yauzl.ZipFile;
  try {
    zip = await yauzl.openPromise(file, {
      lazyEntries: true,
      autoClose: false,
      validateEntrySizes: true,
      strictFileNames: true,
    });
  } catch {
    throw unreadable();
  }
  // Errors surface through nextEntry and the entry streams; one between them must never go unhandled.
  zip.on('error', () => undefined);
  return zip;
}

/** The zip's next entry, or null at its end. */
function nextEntry(zip: yauzl.ZipFile): Promise<yauzl.Entry | null> {
  return new Promise((resolve, reject) => {
    const done = () => {
      zip.off('entry', onEntry);
      zip.off('end', onEnd);
      zip.off('error', onError);
    };
    const onEntry = (entry: yauzl.Entry) => {
      done();
      resolve(entry);
    };
    const onEnd = () => {
      done();
      resolve(null);
    };
    const onError = () => {
      done();
      reject(unreadable());
    };
    zip.on('entry', onEntry);
    zip.on('end', onEnd);
    zip.on('error', onError);
    zip.readEntry();
  });
}

/** An entry's bytes; the zip's own size check stops one longer than it says. */
async function readEntry(zip: yauzl.ZipFile, entry: yauzl.Entry): Promise<Buffer> {
  try {
    const chunks: Buffer[] = [];
    for await (const chunk of await zip.openReadStreamPromise(entry)) chunks.push(chunk as Buffer);
    return Buffer.concat(chunks);
  } catch {
    throw unreadable();
  }
}

/** Calls `visit` with each record `wanted` names, in the zip's order. */
async function eachRecord(
  zip: yauzl.ZipFile,
  wanted: (id: string) => boolean,
  visit: (record: OsvRecord) => void,
  deps: Pick<DumpsDeps, 'yieldTo'>,
  signal: AbortSignal,
): Promise<void> {
  if (zip.entryCount > ENTRIES_MAX) throw unreadable();
  let read = 0;
  for (let entry = await nextEntry(zip); entry !== null; entry = await nextEntry(zip)) {
    if (signal.aborted) throw suiteError('CANCELLED', 'Reading the vulnerability data was cancelled');
    const id = /^([A-Za-z0-9][A-Za-z0-9._:-]{0,63})\.json$/.exec(entry.fileName)?.[1];
    if (id === undefined || !wanted(id) || entry.uncompressedSize > ENTRY_MAX_BYTES) continue;
    const bytes = await readEntry(zip, entry);
    let parsed: ReturnType<typeof OsvRecordSchema.safeParse> | null = null;
    try {
      parsed = OsvRecordSchema.safeParse(JSON.parse(bytes.toString('utf8')));
    } catch {
      // A record that isn't JSON is left out.
    }
    // Outside the try: what `visit` refuses (too many rows) stops the read.
    if (parsed?.success && parsed.data.id === id) visit(parsed.data);
    if (++read % YIELD_EVERY === 0) await deps.yieldTo();
  }
}

export function createDumps(deps: DumpsDeps): Dumps {
  async function download(dump: string, signal: AbortSignal): Promise<string> {
    const file = fileOf(deps.dataDir, dump);
    // A name of its own: two downloads never write one file (security review).
    const part = `${file}.${randomUUID()}.part`;
    await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    try {
      const response = await deps.download(
        `https://${DUMPS_HOST}/${encodeURIComponent(dump)}/all.zip`,
        signal,
      );
      if (response === null || response.body === null) {
        await response?.body?.cancel();
        throw suiteError('IO_ERROR', `${DUMPS_HOST} has no data for ${dump}`);
      }
      if (Number(response.headers.get('content-length')) > DUMP_MAX_BYTES) {
        await response.body.cancel();
        throw suiteError('IO_ERROR', `${DUMPS_HOST} sent too large a file`);
      }
      let size = 0;
      const counted = Readable.fromWeb(response.body as WebReadableStream<Uint8Array>).map(
        (chunk: Buffer) => {
          // Turned off while it streams: the rest isn't fetched, and the run's rule ends with it (security review).
          if (!deps.enabled()) feedOff('osvDumps');
          size += chunk.byteLength;
          if (size > DUMP_MAX_BYTES) throw suiteError('IO_ERROR', `${DUMPS_HOST} sent too large a file`);
          return chunk;
        },
      );
      await pipeline(counted, createWriteStream(part, { mode: 0o600 }));
      await rename(part, file);
      return file;
    } catch (error) {
      await rm(part, { force: true });
      if (signal.aborted) throw suiteError('CANCELLED', 'The download was cancelled');
      if (isSuiteError(error)) throw error;
      throw unreadable();
    }
  }

  const rowsMax = deps.rowsMax ?? INDEX_ROWS_MAX;

  async function index(dump: string, file: string, signal: AbortSignal): Promise<void> {
    const zip = await openZip(file);
    const rows: { ecosystem: string; name: string; id: string }[] = [];
    try {
      await eachRecord(
        zip,
        () => true,
        (record) => {
          if (record.withdrawn !== undefined) return;
          for (const entry of record.affected ?? []) {
            const ecosystem = entry.package?.ecosystem;
            if (entry.package && ecosystem !== undefined && dumpOf(ecosystem) === dump)
              if (rows.push({ ecosystem, name: entry.package.name, id: record.id }) > rowsMax)
                throw suiteError('IO_ERROR', `${DUMPS_HOST} sent a dump with too many records to index`);
          }
        },
        deps,
        signal,
      );
    } finally {
      zip.close();
    }
    deps.cache.putOfflineIndex(dump, rows, deps.now());
  }

  /** The download and index running for each dump: scans that need the same dump wait for the one already going. */
  const running = new Map<string, Promise<void>>();
  function fetchDump(dump: string, signal: AbortSignal): Promise<void> {
    let run = running.get(dump);
    if (!run) {
      run = (async () => index(dump, await download(dump, signal), signal))().finally(() =>
        running.delete(dump),
      );
      running.set(dump, run);
    }
    return run;
  }

  return {
    async prune(offline) {
      for (const { dump, fetchedAt } of deps.cache.dumps()) {
        if (running.has(dump) || (offline && deps.now() - fetchedAt < DUMP_KEEP_MS)) continue;
        deps.cache.dropDump(dump);
        if (Object.hasOwn(DUMP_FILES, dump)) await rm(fileOf(deps.dataDir, dump), { force: true });
      }
      // Off: what a failed or stopped download left too. The folder is the dumps' own, at a fixed path.
      if (!offline && running.size === 0)
        await rm(path.join(deps.dataDir, 'monitor', 'osv'), { recursive: true, force: true });
    },
    async ensure(dumps, signal, force = false) {
      for (const dump of new Set(dumps)) {
        const at = deps.cache.dumpFetchedAt(dump);
        if (!force && at !== null && at > deps.now() - DUMP_TTL_MS && !running.has(dump)) continue;
        await fetchDump(dump, signal);
      }
    },
    async records(dump, ids, signal) {
      if (ids.size === 0) return [];
      const zip = await openZip(fileOf(deps.dataDir, dump));
      const records: OsvRecord[] = [];
      try {
        await eachRecord(
          zip,
          (id) => ids.has(id),
          (record) => records.push(record),
          deps,
          signal,
        );
      } finally {
        zip.close();
      }
      return records;
    },
  };
}
