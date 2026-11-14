import { readFileSync } from 'node:fs';

import {
  defaultSettings,
  type MonitorLocation,
  type MonitorPackage,
  type MonitorScope,
  type Settings,
} from '@suite/contracts';
import { createEgressGate, memoryLedgerSink } from '@suite/egress';
import Database from 'better-sqlite3';
import { vi } from 'vitest';

import { createOsvFeeds } from '../feeds';
import type { ScannedPackage } from '../findings';
import { createOsvClient } from '../osv/client';
import { OsvRecordSchema, type OsvRecord } from '../osv/schema';
import type { TargetStore } from '../service';
import { createVulnsStore, VULNS_DB_SCHEMA } from '../store';

// OSV's answers recorded from api.osv.dev on 2026-11-14 (packages/core/test/monitor/osv): one querybatch for openssl
// on Ubuntu 24.04, guzzlehttp/guzzle 7.4.4, axios 1.5.0 and left-pad 1.3.0, and five records. Tests never reach the
// network: what they don't find here they build.

const OSV = new URL('../../../../../test/monitor/osv/', import.meta.url);

export const recordedBatch = (): string => readFileSync(new URL('querybatch.json', OSV), 'utf8');

export const recorded = (id: string): OsvRecord =>
  OsvRecordSchema.parse(JSON.parse(readFileSync(new URL(`vulns/${id}.json`, OSV), 'utf8')));

export const pkg = (ecosystem: string, name: string, version: string): MonitorPackage => ({
  ecosystem,
  name,
  version,
});

export function scanned(
  p: MonitorPackage,
  scope: MonitorScope = 'os',
  location: MonitorLocation = { kind: 'os' },
  isPrivate = false,
): ScannedPackage {
  return { package: p, scope, location, private: isPrivate };
}

export const OPENSSL = pkg('Ubuntu:24.04:LTS', 'openssl', '3.0.13-0ubuntu3.1');
export const GUZZLE = pkg('Packagist', 'guzzlehttp/guzzle', '7.4.4');
export const JINJA = pkg('PyPI', 'jinja2', '2.10');
/** A release's Composer file: a location of its own kind, so a test can spread it with another `file`. */
export const COMPOSER_FILE: Extract<MonitorLocation, { kind: 'release' }> = {
  kind: 'release',
  app: 'shop',
  file: 'vendor/composer/installed.json',
  dev: false,
};

/** A record built for a case the recordings don't hold. */
export function built(id: string, patch: Partial<OsvRecord> = {}): OsvRecord {
  return OsvRecordSchema.parse({ id, modified: '2026-11-01T00:00:00Z', ...patch });
}

export interface Sent {
  url: string;
  body: { queries: { package: Record<string, unknown>; version: string; page_token?: string }[] } | null;
}

/**
 * A real egress gate over a stubbed global fetch (the gate's own fetch calls it, after its checks): nothing connects,
 * and the rules, the ledger and the settings behave as in the core. `answer` gives each request's response.
 */
export function feedHarness(answer: (sent: Sent) => Response | Promise<Response>) {
  const sent: Sent[] = [];
  let inFlight = 0;
  let most = 0;
  vi.stubGlobal('fetch', async (input: URL | string, init: RequestInit = {}) => {
    const request: Sent = {
      url: String(input),
      body: typeof init.body === 'string' ? (JSON.parse(init.body) as Sent['body']) : null,
    };
    sent.push(request);
    inFlight += 1;
    most = Math.max(most, inFlight);
    await new Promise((resolve) => setTimeout(resolve, 1));
    inFlight -= 1;
    return answer(request);
  });
  const sink = memoryLedgerSink();
  const gate = createEgressGate({ sink });
  let settings: Settings = { ...defaultSettings(), 'monitor.vulnerabilityData': true };
  const feeds = createOsvFeeds(gate, () => settings);
  return {
    gate,
    sink,
    feeds,
    client: createOsvClient({ text: feeds.text }),
    sent,
    most: () => most,
    set(patch: Partial<Settings>) {
      settings = { ...settings, ...patch };
    },
  };
}

export const json = (body: unknown, init: ResponseInit = {}): Response =>
  new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
    ...init,
  });

/** A target's store in memory: findings and ignores as the core keeps them, and when its inventory was checked. */
export function memoryTargetStore(): TargetStore & { checked: number[]; close(): void } {
  const db = new Database(':memory:');
  db.exec(VULNS_DB_SCHEMA);
  const checked: number[] = [];
  return {
    ...createVulnsStore(db),
    markChecked: (at) => void checked.push(at),
    checked,
    close: () => db.close(),
  };
}
