import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { silentLogger, startCore } from '@suite/core';
import { createMockCore } from '@suite/mock-core';
import {
  createCoreClient,
  createMainClient,
  createMainServer,
  createMemoryPair,
  type CoreClient,
  type MainClient,
} from '@suite/rpc';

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
 * A stand-in for the main process's secret service (WP 1.8's `safeStorage`), so secret flows run on the real core. Its
 * "ciphertext" is the reversed plaintext with a prefix: clearly not the plaintext, and checkable in tests.
 */
function testMainClient(): MainClient {
  const [client, server] = createMemoryPair();
  createMainServer({
    handlers: {
      'main.secrets.encrypt': ({ plaintext }) => ({
        ciphertext: `test:${[...plaintext].reverse().join('')}`,
      }),
      'main.secrets.decrypt': ({ ciphertext }) => ({
        plaintext: [...ciphertext.replace(/^test:/, '')].reverse().join(''),
      }),
      'main.secrets.status': () => ({ available: true, backend: 'test', weak: false }),
    },
  }).connect(server);
  return createMainClient(client);
}

/**
 * The real core with a fresh data directory, so WP 1.7's SQLite store (which replaces the memory store behind
 * `openStore`) gets an empty database for every case without changes here.
 */
function coreTarget(): Target {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'suite-contract-'));
  const core = startCore({
    parentPort: null,
    paths: { dataDir, tempDir: path.join(dataDir, 'tmp'), logsDir: path.join(dataDir, 'logs') },
    logger: silentLogger,
    main: testMainClient(),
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

/** Targets to run: all, or the comma-separated list in SUITE_CONTRACT_TARGETS (e.g. `mock`). */
export function selectedTargets(env: Record<string, string | undefined> = process.env): TargetName[] {
  const wanted = env['SUITE_CONTRACT_TARGETS']
    ?.split(',')
    .map((t) => t.trim())
    .filter(Boolean);
  if (!wanted?.length) return [...TARGETS];
  const unknown = wanted.filter((t) => !TARGETS.includes(t as TargetName));
  if (unknown.length > 0) throw new Error(`Unknown contract target(s): ${unknown.join(', ')}`);
  return wanted as TargetName[];
}
