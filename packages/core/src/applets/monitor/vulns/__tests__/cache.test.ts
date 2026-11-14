import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { openFeedsCache, QUERY_TTL_MS, type FeedsCache } from '../cache';
import { recorded } from './fixtures';

// The security review of #834: feeds.db keeps an OSV record only while a cached answer names it.

describe('the feeds cache', () => {
  const GUZZLE = '["Packagist","guzzlehttp/guzzle","7.4.4"]';
  const OPENSSL = '["Ubuntu:24.04:LTS","openssl","3.0.13-0ubuntu3.2"]';
  const now = Date.parse('2026-11-14T10:00:00Z');
  let dir = '';
  let cache: FeedsCache;
  const hit = (id: string) => ({ id, modified: recorded(id).modified });

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'suite-feeds-cache-'));
    cache = openFeedsCache(dir);
  });
  afterEach(() => {
    cache.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('drops a record once no cached answer names it', () => {
    const ids = ['GHSA-q559-8m2m-g699', 'UBUNTU-CVE-2024-2511'];
    cache.putHits(
      [
        [GUZZLE, [hit(ids[0]!)]],
        [OPENSSL, [hit(ids[1]!)]],
      ],
      now,
    );
    cache.putRecords(
      ids.map((id) => recorded(id)),
      now,
    );
    // openssl's answer ages out after twice the TTL; guzzle's is asked again.
    cache.putHits([[GUZZLE, [hit(ids[0]!)]]], now + 2 * QUERY_TTL_MS);
    expect([...cache.records(ids).keys()]).toEqual([ids[0]]);
    cache.putHits([[GUZZLE, []]], now + 2 * QUERY_TTL_MS);
    expect(cache.records(ids).size).toBe(0);
  });
});
