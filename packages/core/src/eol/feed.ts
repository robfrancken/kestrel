import { readFileSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';

import {
  isSuiteError,
  MONITOR_EOL_PRODUCTS,
  MONITOR_FEED_HOSTS,
  suiteError,
  type EgressPurpose,
  type MonitorEolProduct,
  type MonitorFeedStatus,
  type SuiteErrorCode,
} from '@suite/contracts';
import type { EgressGate } from '@suite/egress';
import { z } from 'zod';

import { networkError, readText } from '#core/egress/http';
import { writeAtomically } from '#core/util/atomic-write';
import { EOL_VERSION, type EolRelease } from './releases';

// endoflife.date's data (monitor applet design §4.7, §4.15, MON-20): `GET /api/v1/products/<product>/` for each of
// the twelve products, weekly, kept in <dataDir>/eol/products.json. Only while `monitor.endOfLifeData` is on: off, no
// request is made and a refresh is EGRESS_DENIED. Every product is fetched every time, whatever the servers run, so a
// request says nothing about them: no version, no package, no host leaves the computer, only the product's name.
//
// Each refresh is admitted by a rule of its own for endoflife.date:443 alone, which lasts the refresh (the plugin
// registry's way: nothing is left allowed once the setting is off), with no redirect followed and no header beyond
// `accept`. An answer is read up to 1 MiB and parsed with a schema; of each release only its name, dates, flags and
// latest patch are kept, the names and patches matching a version's pattern. Errors are codes and fixed text: never
// the URL, never the answer (the core's HTTP helpers, egress/http.ts, read the capped body and name network failures).

const HOST = MONITOR_FEED_HOSTS.endOfLife;
const PORT = 443;
export const EOL_PRODUCT_MAX_BYTES = 1024 * 1024;
/** Weekly (§4.7). */
export const EOL_STALE_MS = 7 * 86_400_000;
const TIMEOUT_MS = 30_000;
/** Twelve requests of at most 30 s each. */
const RULE_MS = 10 * 60_000;
/** After a refresh failed, how long a list waits before it asks again on its own (a refresh asked for still runs). */
export const EOL_RETRY_MS = 60 * 60_000;
const RELEASES_MAX = 1000;
const FILE = 'products.json';

export const eolPurpose: EgressPurpose = {
  applet: 'monitor',
  reason: 'end-of-life data',
  source: { kind: 'feed', id: 'endOfLife' },
};

/** Every product's releases, and when they were fetched. */
export interface EolData {
  fetchedAt: string;
  products: Partial<Record<MonitorEolProduct, EolRelease[]>>;
}

export interface EolFeedDeps {
  /** <dataDir>/eol. */
  dir: string;
  gate: EgressGate;
  /** `monitor.endOfLifeData`. */
  enabled: () => boolean;
  now: () => number;
}

export interface EolFeed {
  /** The data as last fetched, or null when it never was. Never fetches. */
  data(): EolData | null;
  /**
   * The data to judge by: null while off; on, a first fetch is awaited and week-old data refreshed behind it. Never
   * throws: a failed fetch leaves its code in status().
   */
  ready(): Promise<EolData | null>;
  /** Fetches every product again: EGRESS_DENIED while off; a refresh that is running is joined. */
  refresh(signal?: AbortSignal): Promise<EolData>;
  status(): MonitorFeedStatus;
}

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const StoredReleaseSchema = z.object({
  name: z.string().regex(EOL_VERSION),
  isEol: z.boolean().nullable(),
  eolFrom: day.nullable(),
  isEoas: z.boolean().nullable(),
  eoasFrom: day.nullable(),
  latest: z.string().regex(EOL_VERSION).nullable(),
});

const StoredSchema = z.object({
  fetchedAt: z.iso.datetime(),
  products: z.partialRecord(z.enum(MONITOR_EOL_PRODUCTS), z.array(StoredReleaseSchema).max(RELEASES_MAX)),
});

/** endoflife.date's answer: its releases, each checked on its own (one it can't read is left out). */
const AnswerSchema = z.object({
  result: z.object({ releases: z.array(z.unknown()).max(RELEASES_MAX) }),
});

const AnswerReleaseSchema = z.object({
  name: z.string().regex(EOL_VERSION),
  isEol: z.boolean().nullish(),
  eolFrom: day.nullish(),
  isEoas: z.boolean().nullish(),
  eoasFrom: day.nullish(),
  latest: z.object({ name: z.unknown() }).nullish(),
});

/** A product's releases from endoflife.date's answer; IO_ERROR when it isn't one. */
export function parseEolAnswer(text: string): EolRelease[] {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw suiteError('IO_ERROR', `${HOST} sent an answer that isn’t JSON.`);
  }
  const answer = AnswerSchema.safeParse(json);
  if (!answer.success) throw suiteError('IO_ERROR', `${HOST} sent an answer in another shape.`);
  const releases: EolRelease[] = [];
  for (const item of answer.data.result.releases) {
    const release = AnswerReleaseSchema.safeParse(item);
    if (!release.success) continue;
    const { name, isEol, eolFrom, isEoas, eoasFrom, latest } = release.data;
    const patch = latest?.name;
    releases.push({
      name,
      isEol: isEol ?? null,
      eolFrom: eolFrom ?? null,
      isEoas: isEoas ?? null,
      eoasFrom: eoasFrom ?? null,
      latest: typeof patch === 'string' && EOL_VERSION.test(patch) ? patch : null,
    });
  }
  return releases;
}

async function fetchProduct(
  gate: EgressGate,
  product: MonitorEolProduct,
  signal: AbortSignal,
): Promise<EolRelease[]> {
  const url = `https://${HOST}/api/v1/products/${product}/`;
  const stop = AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]);
  try {
    const response = await gate.fetch(
      url,
      { signal: stop, headers: { accept: 'application/json' } },
      eolPurpose,
      { redirect: 'error', ownRulesOnly: true },
    );
    if (response.status !== 200) {
      await response.body?.cancel().catch(() => undefined);
      throw response.status === 429
        ? suiteError('RATE_LIMITED', `${HOST} asked to wait before the next request.`, { retryable: true })
        : suiteError('IO_ERROR', `${HOST} answered ${response.status}.`, {
            retryable: response.status >= 500,
          });
    }
    return parseEolAnswer(await readText(response, HOST, EOL_PRODUCT_MAX_BYTES));
  } catch (error) {
    if (signal.aborted) throw suiteError('CANCELLED', 'The end-of-life refresh was cancelled.');
    if (stop.aborted)
      throw suiteError('TIMEOUT', `${HOST} didn’t answer within ${TIMEOUT_MS / 1000} s.`, {
        retryable: true,
      });
    if (isSuiteError(error)) throw error;
    throw networkError(error, HOST, url);
  }
}

const denial = () =>
  suiteError('EGRESS_DENIED', 'End-of-life data is turned off.', {
    data: { host: HOST, port: PORT, applet: eolPurpose.applet, reason: eolPurpose.reason },
  });

export function createEolFeed(deps: EolFeedDeps): EolFeed {
  const file = path.join(deps.dir, FILE);
  let loaded = false;
  let current: EolData | null = null;
  let error: SuiteErrorCode | null = null;
  let running: Promise<EolData> | null = null;
  let failedAt = Number.NEGATIVE_INFINITY;

  function data(): EolData | null {
    if (!loaded) {
      loaded = true;
      try {
        const stored = StoredSchema.safeParse(JSON.parse(readFileSync(file, 'utf8')));
        if (stored.success) current = stored.data;
      } catch {
        // No data yet, or a file this version can't read: the next refresh writes it again.
      }
    }
    return current;
  }

  async function fetchAll(signal: AbortSignal): Promise<EolData> {
    const rule = deps.gate.allow({
      host: HOST,
      port: PORT,
      protocol: 'https',
      purpose: eolPurpose,
      // The gate's own clock decides when a rule expires, so it is set from the real time.
      expiresAt: new Date(Date.now() + RULE_MS).toISOString(),
    });
    try {
      const products: EolData['products'] = {};
      for (const product of MONITOR_EOL_PRODUCTS) {
        // Turned off while it runs: the rest isn't asked for.
        if (!deps.enabled()) throw denial();
        products[product] = await fetchProduct(deps.gate, product, signal);
      }
      const next: EolData = { fetchedAt: new Date(deps.now()).toISOString(), products };
      await mkdir(deps.dir, { recursive: true, mode: 0o700 });
      await writeAtomically(file, JSON.stringify(next), { what: 'End-of-life data', mode: 0o600 });
      return next;
    } finally {
      rule.revoke();
    }
  }

  function refresh(signal: AbortSignal = new AbortController().signal): Promise<EolData> {
    if (!deps.enabled()) return Promise.reject(denial());
    running ??= fetchAll(signal)
      .then((next) => {
        current = next;
        loaded = true;
        error = null;
        return next;
      })
      .catch((failure: unknown) => {
        error = isSuiteError(failure) ? failure.code : 'INTERNAL';
        failedAt = deps.now();
        throw failure;
      })
      .finally(() => {
        running = null;
      });
    return running;
  }

  return {
    data,
    async ready() {
      if (!deps.enabled()) return null;
      const known = data();
      // Offline or refused: every list doesn't ask again.
      if (deps.now() - failedAt < EOL_RETRY_MS) return known;
      if (known === null) return refresh().catch(() => null);
      if (deps.now() - Date.parse(known.fetchedAt) >= EOL_STALE_MS) void refresh().catch(() => undefined);
      return known;
    },
    refresh,
    status: () => ({ enabled: deps.enabled(), lastRefreshAt: data()?.fetchedAt ?? null, error }),
  };
}
