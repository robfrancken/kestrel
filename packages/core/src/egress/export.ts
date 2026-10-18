import type { LedgerEntry } from '@suite/contracts';

import { writeAtomically } from '../util/atomic-write';

// egress.export (suite principles §3.4): the ledger as JSON for an audit. Ledger rows hold host and port only, so
// the file holds no URL, user name or password.

/** The main process passes the app's version (SUITE_APP_VERSION), as app.info reads it. */
const appVersion = (): string => process.env['SUITE_APP_VERSION'] ?? '0.0.0';

export async function exportLedger(entries: LedgerEntry[], filePath: string): Promise<{ count: number }> {
  const file = { exportedAt: new Date().toISOString(), appVersion: appVersion(), entries };
  await writeAtomically(filePath, `${JSON.stringify(file, null, 2)}\n`, {
    what: 'The Network ledger',
    followLinks: true,
  });
  return { count: entries.length };
}
