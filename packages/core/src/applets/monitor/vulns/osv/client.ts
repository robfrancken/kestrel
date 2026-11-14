import { MONITOR_FEED_HOSTS, MonitorPackageSchema, suiteError, type MonitorPackage } from '@suite/contracts';

import { parseJson } from '#core/egress/http';
import { mapLimited } from '#core/util/map-limited';
import type { FeedText } from '../feeds';
import { OsvBatchSchema, OsvRecordSchema, type OsvRecord } from './schema';

// OSV's API (monitor applet design §4.6 steps 4–5, §4.15): POST /v1/querybatch with at most 1,000 queries a request
// and two requests in flight, each result's pages followed; then GET /v1/vulns/<id>, four at a time. Only a package's
// ecosystem, name and version are ever in a body, and an id in a path is an OSV id the schema checked. Answers are
// capped (a batch 32 MiB, a record 1 MiB) and parsed with schemas. Requests go through `text` (feeds.ts): the setting
// checked first, the feed's own rule, no redirect. Failures carry a code and the host only: never the URL, the body or
// what OSV said.

export const OSV_HOST = MONITOR_FEED_HOSTS.osv;
const API = `https://${OSV_HOST}/v1`;
export const BATCH_SIZE = 1000;
const BATCHES_IN_FLIGHT = 2;
const RECORDS_IN_FLIGHT = 4;
const BATCH_MAX_BYTES = 32 * 1024 * 1024;
const RECORD_MAX_BYTES = 1024 * 1024;
/** A query whose pages go on past this is cut there: no package has that many vulnerabilities. */
const PAGES_MAX = 20;

export interface OsvHit {
  id: string;
  modified: string;
}

export interface OsvClient {
  /** The vulnerabilities OSV matched to each package, by `packageKey`. */
  query(packages: readonly MonitorPackage[], signal: AbortSignal): Promise<Map<string, OsvHit[]>>;
  /** A record; null when OSV no longer has it. */
  record(id: string, signal: AbortSignal): Promise<OsvRecord | null>;
}

/** One key per (ecosystem, name, version): the dedupe across servers and Projects (§4.6 step 3). */
export const packageKey = (pkg: MonitorPackage): string =>
  JSON.stringify([pkg.ecosystem, pkg.name, pkg.version]);

/** The package a key names; null for anything packageKey didn't write. */
export function packageFromKey(key: string): MonitorPackage | null {
  try {
    const [ecosystem, name, version] = JSON.parse(key) as unknown[];
    const parsed = MonitorPackageSchema.safeParse({ ecosystem, name, version });
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function createOsvClient(deps: { text: FeedText }): OsvClient {
  /** One request's JSON (null for a 404, or text that isn't JSON). */
  async function send(
    url: string,
    init: Omit<RequestInit, 'signal' | 'redirect'>,
    maxBytes: number,
    signal: AbortSignal,
  ) {
    const text = await deps.text(url, init, maxBytes, signal);
    return text === null ? null : parseJson(text);
  }

  const unreadable = () => suiteError('IO_ERROR', `${OSV_HOST} sent an answer that isn't OSV's`);

  /** One querybatch: each query's hits, and the page token of those with more. */
  async function batch(
    queries: { pkg: MonitorPackage; pageToken?: string }[],
    signal: AbortSignal,
  ): Promise<{ hits: OsvHit[]; next?: string }[]> {
    const body = JSON.stringify({
      queries: queries.map(({ pkg, pageToken }) => ({
        package: { ecosystem: pkg.ecosystem, name: pkg.name },
        version: pkg.version,
        ...(pageToken === undefined ? {} : { page_token: pageToken }),
      })),
    });
    const answer = OsvBatchSchema.safeParse(
      await send(
        `${API}/querybatch`,
        { method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/json' }, body },
        BATCH_MAX_BYTES,
        signal,
      ),
    );
    if (!answer.success || answer.data.results.length !== queries.length) throw unreadable();
    return answer.data.results.map((result) => ({
      hits: result.vulns ?? [],
      ...(result.next_page_token === undefined ? {} : { next: result.next_page_token }),
    }));
  }

  return {
    async query(packages, signal) {
      const found = new Map<string, OsvHit[]>(packages.map((pkg) => [packageKey(pkg), []]));
      let pending: { pkg: MonitorPackage; pageToken?: string }[] = [
        ...new Map(packages.map((p) => [packageKey(p), { pkg: p }])).values(),
      ];
      for (let page = 0; pending.length > 0 && page < PAGES_MAX; page += 1) {
        const chunks: (typeof pending)[] = [];
        for (let i = 0; i < pending.length; i += BATCH_SIZE) chunks.push(pending.slice(i, i + BATCH_SIZE));
        const answers = await mapLimited(chunks, BATCHES_IN_FLIGHT, (chunk, s) => batch(chunk, s), signal);
        const next: typeof pending = [];
        answers.forEach((results, c) =>
          results.forEach((result, q) => {
            const { pkg } = chunks[c]![q]!;
            found.get(packageKey(pkg))!.push(...result.hits);
            if (result.next !== undefined) next.push({ pkg, pageToken: result.next });
          }),
        );
        pending = next;
      }
      return found;
    },

    async record(id, signal) {
      const answer = await send(
        `${API}/vulns/${encodeURIComponent(id)}`,
        { method: 'GET', headers: { accept: 'application/json' } },
        RECORD_MAX_BYTES,
        signal,
      );
      if (answer === null) return null;
      const parsed = OsvRecordSchema.safeParse(answer);
      if (!parsed.success || parsed.data.id !== id) throw unreadable();
      return parsed.data;
    },
  };
}

/** Records for `ids`, four at a time; ids OSV no longer has are left out. */
export async function fetchRecords(
  client: OsvClient,
  ids: readonly string[],
  signal: AbortSignal,
): Promise<OsvRecord[]> {
  const records = await mapLimited(ids, RECORDS_IN_FLIGHT, (id, s) => client.record(id, s), signal);
  return records.filter((record): record is OsvRecord => record !== null);
}
