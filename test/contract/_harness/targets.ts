import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { silentLogger, startCore } from '@freetable/core';
import { createMockCore } from '@freetable/mock-core';
import { createCoreClient, createMemoryPair, type CoreClient } from '@freetable/rpc';

// The two implementations every contract file runs against (spec 04 §1): the mock core, and the real core over an
// in-memory transport. Both validate every result against the catalog (spec 02 §4.5).

export type TargetName = 'mock' | 'core';

export const TARGETS: readonly TargetName[] = ['mock', 'core'];

export interface Target {
  readonly name: TargetName;
  /** Connects another window to the same target, for broadcast and origin-routing cases. */
  openWindow(windowId?: string): CoreClient;
  close(): void;
}

function mockTarget(): Target {
  const mock = createMockCore({ validateResults: true });
  return {
    name: 'mock',
    openWindow: (windowId = 'contract') => mock.createClient({ windowId, validateResults: true }),
    close: () => mock.close(),
  };
}

/**
 * The real core with a fresh data directory, so WP 1.7's SQLite store (which replaces the memory store behind
 * `openStore`) gets an empty database for every case without changes here.
 */
function coreTarget(): Target {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'ft-contract-'));
  const core = startCore({
    parentPort: null,
    paths: { dataDir, tempDir: path.join(dataDir, 'tmp'), logsDir: path.join(dataDir, 'logs') },
    logger: silentLogger,
    validateResults: true,
  });
  return {
    name: 'core',
    openWindow(windowId = 'contract') {
      const [client, server] = createMemoryPair();
      core.connect(server);
      return createCoreClient(client, { windowId, validateResults: true });
    },
    close() {
      core.close();
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

export function createTarget(name: TargetName): Target {
  return name === 'mock' ? mockTarget() : coreTarget();
}

/** Targets to run: all, or the comma-separated list in FT_CONTRACT_TARGETS (e.g. `mock`). */
export function selectedTargets(env: Record<string, string | undefined> = process.env): TargetName[] {
  const wanted = env['FT_CONTRACT_TARGETS']
    ?.split(',')
    .map((t) => t.trim())
    .filter(Boolean);
  if (!wanted?.length) return [...TARGETS];
  const unknown = wanted.filter((t) => !TARGETS.includes(t as TargetName));
  if (unknown.length > 0) throw new Error(`Unknown contract target(s): ${unknown.join(', ')}`);
  return wanted as TargetName[];
}
