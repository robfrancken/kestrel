import type { LedgerEntry } from '@suite/contracts';

import type { Scenario } from './scenarios';
import { CONNECTION_IDS } from './connections';

// The Network ledger the mock serves (suite principles §3.4): what the fixture connections and the update check would
// have used. `sourceName` and `allowed` are filled in from the mock's current connections.

export type CannedLedgerRow = Omit<LedgerEntry, 'sourceName' | 'allowed'>;

const FIRST = '2026-09-01T09:00:00.000Z';
const LAST = '2026-09-29T16:20:00.000Z';

const FIXTURE_ROWS: CannedLedgerRow[] = [
  {
    host: 'bastion.eu.example.com',
    port: 22,
    protocol: 'ssh',
    applet: 'database',
    reason: 'ssh',
    source: { kind: 'connection', id: CONNECTION_IDS.prodEu },
    firstSeen: FIRST,
    lastUsed: LAST,
    count: 14,
    blocked: 0,
  },
  {
    host: 'staging-db.example.com',
    port: 3306,
    protocol: 'tcp',
    applet: 'database',
    reason: 'database',
    source: { kind: 'connection', id: CONNECTION_IDS.stagingShop },
    firstSeen: FIRST,
    lastUsed: '2026-09-28T11:05:00.000Z',
    count: 6,
    blocked: 0,
  },
  {
    host: 'github.com',
    port: 443,
    protocol: 'https',
    applet: 'shell',
    reason: 'update',
    source: { kind: 'update' },
    firstSeen: FIRST,
    lastUsed: LAST,
    count: 9,
    blocked: 0,
  },
];

/** A replica host staging-shop's driver reached for that nothing configured: refused twice. */
const BLOCKED_ROW: CannedLedgerRow = {
  host: 'replica.staging.example.com',
  port: 3306,
  protocol: 'tcp',
  applet: 'database',
  reason: 'database',
  source: { kind: 'connection', id: CONNECTION_IDS.stagingShop },
  firstSeen: '2026-09-28T11:06:00.000Z',
  lastUsed: '2026-09-28T11:07:00.000Z',
  count: 0,
  blocked: 2,
};

export function cannedLedger(scenario: Pick<Scenario, 'name' | 'fixtures'>): CannedLedgerRow[] {
  if (!scenario.fixtures) return [];
  return structuredClone(scenario.name === 'errors' ? [...FIXTURE_ROWS, BLOCKED_ROW] : FIXTURE_ROWS);
}
