import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

// Every test gets its own SUITE_DATA_DIR (WP 2.9 acceptance criterion 3): parallel workers never share settings,
// connections, secrets, workspaces or logs.

export function freshDataDir(): string {
  return mkdtempSync(path.join(tmpdir(), 'suite-e2e-'));
}

/** Retries because Windows can hold a file open for a moment after the app quits. */
export function removeDataDir(dataDir: string): void {
  rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
