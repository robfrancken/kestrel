import { CAPTURE_LIMITS, type CaptureConsoleEntry, type CaptureRequest } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { elideUrl, redactCapture } from '../capture/redact';

// Review Phase 3 plan §3.1.6 and review focus 3 (PR 8): what a capture keeps of what the page did. URLs keep scheme,
// host, port and path, with every query value elided, no fragment and no user name; a long opaque path segment goes
// too. Console text loses anything shaped like a secret. At most 500 console entries and 500 requests are kept (the
// newest), and 512 KiB of JSON; what is left out is counted.

const entry = (text: string, patch: Partial<CaptureConsoleEntry> = {}): CaptureConsoleEntry => ({
  level: 'log',
  text,
  source: null,
  at: '2026-10-28T10:00:00.000Z',
  ...patch,
});

const request = (url: string, patch: Partial<CaptureRequest> = {}): CaptureRequest => ({
  method: 'GET',
  url,
  type: 'fetch',
  status: 200,
  mime: 'application/json',
  bytes: 120,
  ms: 12,
  failed: null,
  blocked: false,
  requestId: null,
  ...patch,
});

const capture = (patch: Partial<Parameters<typeof redactCapture>[0]> = {}) => ({
  url: 'https://shop.test/orders?token=s3cret#tab=2',
  console: [] as CaptureConsoleEntry[],
  network: [] as CaptureRequest[],
  dropped: { console: 0, network: 0 },
  ...patch,
});

describe('elideUrl', () => {
  it('keeps scheme, host, port and path, eliding every query value, the fragment and any user name', () => {
    expect(elideUrl('https://ana:pw@shop.test:8443/orders/128?token=s3cret&page=2#refunds')).toBe(
      'https://shop.test:8443/orders/128?token=…&page=…',
    );
    expect(elideUrl('http://shop.localhost:8180/')).toBe('http://shop.localhost:8180/');
  });

  it('elides a long opaque path segment, and keeps at most 50 query keys', () => {
    expect(elideUrl(`https://shop.test/reset/${'Ab3_'.repeat(8)}/done`)).toBe(
      'https://shop.test/reset/…/done',
    );
    const many = Array.from({ length: 60 }, (_, i) => `k${i}=v`).join('&');
    expect(elideUrl(`https://shop.test/?${many}`).split('&')).toHaveLength(50);
  });

  // Security review of #365.
  it('elides a secret outside query values: a bare key, a JWT segment, ;jsessionid and an encoded token', () => {
    const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJlMTIz';
    expect(elideUrl(`https://shop.test/cb?${'abcdef0123456789'.repeat(2)}`)).toBe('https://shop.test/cb?…=…');
    expect(elideUrl(`https://shop.test/cb?${jwt}&page=2`)).toBe('https://shop.test/cb?…=…&page=…');
    expect(elideUrl(`https://shop.test/cb?${'k'.repeat(65)}=1`)).toBe('https://shop.test/cb?…=…');
    expect(elideUrl(`https://shop.test/auth/${jwt}/done`)).toBe('https://shop.test/auth/…/done');
    expect(elideUrl('https://shop.test/orders;jsessionid=1A2B3C4D5E/items')).toBe(
      'https://shop.test/orders;jsessionid=…/items',
    );
    expect(elideUrl('https://shop.test/t/abcdefghij%2Bklmnopqrst%2Fuvwxyz012/x')).toBe(
      'https://shop.test/t/…/x',
    );
    expect(elideUrl('https://shop.test/reset/password=hunter2/x')).toBe('https://shop.test/reset/…/x');
    // Ordinary paths and keys stay.
    expect(elideUrl('https://shop.test/api/v2/orders/128?page=2&sort=desc')).toBe(
      'https://shop.test/api/v2/orders/128?page=…&sort=…',
    );
  });

  it('keeps only the scheme of anything that isn’t http(s)', () => {
    expect(elideUrl('data:text/html;base64,PHNjcmlwdD4=')).toBe('data:…');
    expect(elideUrl('not a url')).toBe('');
  });
});

describe('redactCapture (review focus 3)', () => {
  it('elides the page’s and each request’s URL, and redacts secret-shaped console text', () => {
    const kept = redactCapture(
      capture({
        console: [
          entry('fetch failed: Authorization: Bearer eyJhbGciOi.eyJzdWIiOiIx.c2lnbmF0dXJl', {
            level: 'error',
            source: { url: 'https://shop.test/app.js?v=abc', line: 12 },
          }),
        ],
        network: [
          request('https://api.shop.test/v1/orders?api_key=k123&id=7', { requestId: `r_${'a'.repeat(32)}` }),
        ],
      }),
    );
    expect(kept.url).toBe('https://shop.test/orders?token=…');
    expect(kept.console[0]).toMatchObject({
      text: 'fetch failed: Authorization: Bearer [redacted]',
      source: { url: 'https://shop.test/app.js?v=…', line: 12 },
    });
    expect(kept.network[0]).toMatchObject({
      url: 'https://api.shop.test/v1/orders?api_key=…&id=…',
      requestId: `r_${'a'.repeat(32)}`,
    });
    expect(JSON.stringify(kept)).not.toMatch(/s3cret|k123|eyJ/);
  });

  it('keeps the newest 500 console entries and requests, counting the rest with main’s own', () => {
    const kept = redactCapture(
      capture({
        console: Array.from({ length: 700 }, (_, i) => entry(`line ${i}`)),
        network: Array.from({ length: 520 }, (_, i) => request(`https://shop.test/${i}`)),
        dropped: { console: 3, network: 1 },
      }),
    );
    expect(kept.console).toHaveLength(CAPTURE_LIMITS.consoleEntries);
    expect(kept.console[0]?.text).toBe('line 200');
    expect(kept.network).toHaveLength(CAPTURE_LIMITS.requests);
    expect(kept.dropped).toEqual({ console: 203, network: 21 });
  });

  it('stays within 512 KiB of JSON, leaving out the oldest first', () => {
    const big = 'x '.repeat(999);
    const kept = redactCapture(
      capture({ console: Array.from({ length: 500 }, (_, i) => entry(`${i} ${big}`)) }),
    );
    expect(kept.bytes).toBeLessThanOrEqual(512 * 1024);
    expect(kept.console.length).toBeLessThan(500);
    expect(kept.console.at(-1)?.text.startsWith('499 ')).toBe(true);
    expect(kept.dropped.console).toBe(500 - kept.console.length);
  });

  it('counts errors and failed requests for the step’s badge', () => {
    const kept = redactCapture(
      capture({
        console: [entry('a', { level: 'error' }), entry('b', { level: 'warn' })],
        network: [
          request('https://shop.test/a', { status: 500 }),
          request('https://shop.test/b', { status: null, failed: 'net::ERR_FAILED' }),
          request('https://cdn.test/c', { status: null, blocked: true }),
          request('https://shop.test/d'),
        ],
      }),
    );
    expect(kept.counts).toEqual({ console: 2, errors: 1, requests: 4, failed: 3 });
  });
});
