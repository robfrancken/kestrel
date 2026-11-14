import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { runConformanceSuite } from '@suite/driver-api/conformance';
import { splitStatements } from '@suite/sql-tools';
import { afterAll } from 'vitest';

import { createSqliteFixture } from './conformance.fixture';

// The shared driver conformance suite (spec 02 §7.6, 04 §3) against SQLite files in a temp folder. No Docker:
// `pnpm test:integration packages/driver-sqlite`.

const tempDir = mkdtempSync(join(tmpdir(), 'suite-sqlite-conformance-'));
afterAll(() => rmSync(tempDir, { recursive: true, force: true }));

/**
 * sql-tools' splitter, with CREATE TRIGGER … END bodies put back together: the placeholder splitter of WP 0.2 cuts
 * them at their inner `;`. Remove this once WP 1.4's splitter handles BEGIN … END.
 */
function splitSqlite(sql: string): string[] {
  const out: string[] = [];
  let trigger: string[] | null = null;
  for (const { text } of splitStatements(sql, 'sqlite')) {
    if (trigger) {
      trigger.push(text);
      if (/\bEND$/i.test(text.trim())) {
        out.push(trigger.join(';\n'));
        trigger = null;
      }
    } else if (/^CREATE\s+(?:TEMP\s+|TEMPORARY\s+)?TRIGGER\b/i.test(text) && !/\bEND$/i.test(text.trim())) {
      trigger = [text];
    } else out.push(text);
  }
  if (trigger) out.push(trigger.join(';\n'));
  return out;
}

runConformanceSuite(createSqliteFixture(tempDir), {
  env: { label: 'sqlite', host: null, port: null, user: null, password: null, tempDir },
  databaseName: `conformance_${process.pid}`,
  introspectionStatements: true,
  bulkTables: true,
  splitStatements: splitSqlite,
  skip: {
    notices: 'SQLite raises no notices',
    timestamps: 'SQLite has no session time zone',
  },
});
