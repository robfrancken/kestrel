import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { suiteError } from '@suite/contracts';
import {
  createCoreClient,
  createMainClient,
  createMainServer,
  createMemoryPair,
  type CoreClient,
  type RpcTransport,
} from '@suite/rpc';
import { afterEach, beforeEach } from 'vitest';

import { startCore, type CoreHandle } from '#core/index';
import { runtimeInternals } from '#core/runtime/internals';
import { createSqliteStore } from '#core/store/sqlite';
import { recordingLogger } from '../runtime/fakes';

// A core for the AI service's tests (WP 5.16 PR 2): a SQLite store in a temporary folder, a main process whose secret
// storage really transforms what it seals (so a key's bytes can't turn up in the store by accident), a logger that
// keeps every line, and one window whose every message from the core is recorded.

export interface AiCore {
  root: string;
  core: CoreHandle;
  app: CoreClient;
  logger: ReturnType<typeof recordingLogger>;
  /** Every message the core sent the window: answers, errors and events. */
  wire: string[];
  /** The plaintexts main was asked to seal. */
  sealed: string[];
  /** Every byte the store wrote; closes the core first. */
  storeBytes(): string;
  /** The core's egress gate. */
  gate(): ReturnType<typeof runtimeInternals>['egress'];
  /** Closes the core and starts a new one on the same store, as after a restart. */
  restart(): void;
}

/** main's secret storage, sealing as reversed base64: nothing of the plaintext is left to search for. */
function sealingMain(sealed: string[]) {
  const [client, server] = createMemoryPair();
  createMainServer({
    handlers: {
      'main.secrets.status': () => ({ available: true, backend: 'keychain', weak: false }),
      'main.secrets.encrypt': ({ plaintext }) => {
        sealed.push(plaintext);
        return { ciphertext: `sealed:${[...Buffer.from(plaintext).toString('base64')].reverse().join('')}` };
      },
      'main.secrets.decrypt': ({ ciphertext }) => {
        if (!ciphertext.startsWith('sealed:')) throw suiteError('SECRET_UNAVAILABLE', 'Cannot decrypt');
        const base64 = [...ciphertext.slice('sealed:'.length)].reverse().join('');
        return { plaintext: Buffer.from(base64, 'base64').toString('utf8') };
      },
    },
  }).connect(server);
  return createMainClient(client);
}

/** Records every message `transport` sends. */
function recording(transport: RpcTransport, wire: string[]): RpcTransport {
  return {
    send(message) {
      wire.push(JSON.stringify(message));
      transport.send(message);
    },
    onMessage: (listener) => transport.onMessage(listener),
    ...(transport.onClose
      ? { onClose: (listener: () => void) => transport.onClose?.(listener) ?? (() => undefined) }
      : {}),
    close: () => transport.close(),
  };
}

export function useAiCore(): AiCore {
  const fixture = {} as AiCore;
  let closed = false;
  const start = (): void => {
    closed = false;
    fixture.core = startCore({
      parentPort: null,
      paths: {
        dataDir: fixture.root,
        tempDir: path.join(fixture.root, 'tmp'),
        logsDir: path.join(fixture.root, 'logs'),
      },
      logger: fixture.logger,
      validateResults: true,
      main: sealingMain(fixture.sealed),
      store: createSqliteStore(path.join(fixture.root, 'suite.db')),
    });
    const [a, b] = createMemoryPair();
    fixture.core.connect(recording(b, fixture.wire));
    fixture.app = createCoreClient(a, { windowId: 'w1', validateResults: true });
  };
  beforeEach(() => {
    fixture.root = mkdtempSync(path.join(tmpdir(), 'suite-ai-'));
    fixture.logger = recordingLogger();
    fixture.wire = [];
    fixture.sealed = [];
    start();
  });
  fixture.restart = () => {
    if (!closed) fixture.core.close();
    start();
  };
  fixture.storeBytes = () => {
    if (!closed) fixture.core.close();
    closed = true;
    return readdirSync(fixture.root)
      .filter((name) => name.startsWith('suite.db'))
      .map((name) => readFileSync(path.join(fixture.root, name)).toString('latin1'))
      .join('\n');
  };
  fixture.gate = () => runtimeInternals(fixture.core.services).egress;
  afterEach(() => {
    if (!closed) fixture.core.close();
    rmSync(fixture.root, { recursive: true, force: true });
  });
  return fixture;
}
