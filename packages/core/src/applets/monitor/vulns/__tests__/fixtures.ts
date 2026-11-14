import { readFileSync } from 'node:fs';

import type { MonitorLocation, MonitorPackage, MonitorScope } from '@suite/contracts';

import type { ScannedPackage } from '../findings';
import { OsvRecordSchema, type OsvRecord } from '../osv/schema';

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
export const COMPOSER_FILE: MonitorLocation = {
  kind: 'release',
  app: 'shop',
  file: 'vendor/composer/installed.json',
  dev: false,
};

/** A record built for a case the recordings don't hold. */
export function built(id: string, patch: Partial<OsvRecord> = {}): OsvRecord {
  return OsvRecordSchema.parse({ id, modified: '2026-11-01T00:00:00Z', ...patch });
}
