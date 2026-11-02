import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { MainMethods } from '@suite/contracts';
import {
  FILE_GRANT_MESSAGE,
  FILE_GRANT_RESULT_MESSAGE,
  silentLogger,
  startCore,
  type FileGrantAccess,
  type ParentPortLike,
} from '@suite/core';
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

/** What the core asked the main process to confirm before running a pre-connect command (database 1.x §7). */
export type ConfirmCommandCall = MainMethods['main.confirmCommand']['params'];

export interface Target {
  readonly name: TargetName;
  /** Every `main.confirmCommand` the core sent; the stand-in approves each. Always empty on the mock, which never asks. */
  readonly confirmCommandCalls: readonly ConfirmCommandCall[];
  /** Connects another window to the same target, for broadcast and origin-routing cases. */
  openWindow(windowId?: string): CoreClient;
  /**
   * The user chose these files in main's open or save dialog (ROB-89): on the core, main's grant over the parent port,
   * once the core answered; nothing on the mock, which has no dialogs and refuses no path.
   */
  chooseFiles(paths: readonly string[], access?: FileGrantAccess): Promise<void>;
  /** The core's data folder, which a local client such as `suite-mcp` reads (test/mcp); null on the mock. */
  readonly dataDir: string | null;
  close(): void;
}

/** Each window's target's chooseFiles, for helpers that get only the window (live.ts). */
const choosers = new WeakMap<CoreClient, Target['chooseFiles']>();

/** The user chose these files in one of main's dialogs of the target `core` is connected to (Target.chooseFiles). */
export function chooseFilesFor(core: CoreClient): Target['chooseFiles'] {
  const choose = choosers.get(core);
  if (choose === undefined) throw new Error('Not a contract target window');
  return choose;
}

function mockTarget(): Target {
  const mock = createMockCore({ validateResults: true });
  const chooseFiles = () => Promise.resolve();
  return {
    name: 'mock',
    confirmCommandCalls: [],
    openWindow(windowId = 'contract') {
      const client = mock.createClient({ windowId, validateResults: true });
      choosers.set(client, chooseFiles);
      return client;
    },
    chooseFiles,
    dataDir: null,
    close: () => mock.close(),
  };
}

/**
 * A stand-in for the main process's secret service (WP 1.8's `safeStorage`), so secret flows run on the real core. Its
 * "ciphertext" is the reversed plaintext with a prefix: clearly not the plaintext, and checkable in tests. It approves
 * every pre-connect command, as if the user chose Run in main's dialog, and records the request in `confirmCommandCalls`.
 */
export function testMainClient(confirmCommandCalls: ConfirmCommandCall[]): MainClient {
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
      'main.confirmCommand': (params) => {
        confirmCommandCalls.push(params);
        return { confirmed: true };
      },
      // Every configured program and deploy recipe, as if the user chose Run in main's "Run a program?" box.
      'main.confirmProgram': () => ({ confirmed: true }),
      // WP 5.2: the trust prompt, approved, except for the driver the contract cases decline.
      'main.confirmPlugin': ({ plugin }) => ({ confirmed: plugin.id !== 'decline-me' }),
    },
  }).connect(server);
  return createMainClient(client);
}

/** The main process's side of the core's parent port, for its grants (apps/desktop's file-grants.ts). */
function testParentPort(): ParentPortLike & {
  grant(access: FileGrantAccess, paths: readonly string[]): Promise<void>;
} {
  const listeners = new Set<Parameters<ParentPortLike['on']>[1]>();
  const answers = new Map<number, () => void>();
  let nextId = 1;
  return {
    postMessage(message) {
      const { type, id } = message as { type?: unknown; id?: unknown };
      if (type === FILE_GRANT_RESULT_MESSAGE && typeof id === 'number') answers.get(id)?.();
    },
    on: (_event, listener) => listeners.add(listener),
    off: (_event, listener) => listeners.delete(listener),
    grant(access, paths) {
      const id = nextId++;
      return new Promise((resolve) => {
        answers.set(id, resolve);
        for (const listener of listeners)
          listener({ data: { type: FILE_GRANT_MESSAGE, id, access, paths: [...paths] }, ports: [] });
      });
    },
  };
}

/**
 * The real core with a fresh data directory, so WP 1.7's SQLite store (which replaces the memory store behind
 * `openStore`) gets an empty database for every case without changes here.
 */
function coreTarget(): Target {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'suite-contract-'));
  const confirmCommandCalls: ConfirmCommandCall[] = [];
  const parent = testParentPort();
  const core = startCore({
    parentPort: parent,
    paths: { dataDir, tempDir: path.join(dataDir, 'tmp'), logsDir: path.join(dataDir, 'logs') },
    logger: silentLogger,
    main: testMainClient(confirmCommandCalls),
    validateResults: true,
    // What main hands a packaged core (WP 5.18 plan §3.6), so `mcp.snippets` has something to build from.
    mcp: {
      launcher: {
        command: '/Applications/Suite.app/Contents/MacOS/Suite',
        args: ['/Applications/Suite.app/Contents/Resources/mcp/suite-mcp.js', '--data-dir', dataDir],
        env: { ELECTRON_RUN_AS_NODE: '1' },
        temporary: false,
      },
    },
  });
  const chooseFiles: Target['chooseFiles'] = (paths, access = 'sql') => parent.grant(access, paths);
  return {
    name: 'core',
    confirmCommandCalls,
    openWindow(windowId = 'contract') {
      const [transport, server] = createMemoryPair();
      core.connect(server);
      const client = createCoreClient(transport, { windowId, validateResults: true });
      choosers.set(client, chooseFiles);
      return client;
    },
    chooseFiles,
    dataDir,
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
