import {
  ftError,
  type BroadcastEvent,
  type ConnectionConfig,
  type EventPayload,
  type RoutedEvent,
} from '@suite/contracts';
import { createMainClient, createMainServer, createMemoryPair } from '@suite/rpc';

import type { EventBus, Logger, MainClient, OriginPort } from '../../src/services';

// Test doubles shared by the runtime tests.

export interface SentEvent {
  /** A window's connection id, or 'all' for a broadcast. */
  to: string;
  event: string;
  payload: unknown;
}

/** An EventBus that records what it sends. */
export function recordingEvents(): EventBus & { sent: SentEvent[]; of(event: string): SentEvent[] } {
  const sent: SentEvent[] = [];
  return {
    sent,
    of: (event) => sent.filter((e) => e.event === event),
    broadcast<E extends BroadcastEvent>(event: E, payload: EventPayload<E>) {
      sent.push({ to: 'all', event, payload });
    },
    toOrigin<E extends RoutedEvent>(origin: OriginPort, event: E, payload: EventPayload<E>) {
      sent.push({ to: origin.id, event, payload });
    },
  };
}

/** A logger that keeps every line, so tests can scan it for secrets. */
export function recordingLogger(): Logger & { lines: string[] } {
  const lines: string[] = [];
  const log =
    (level: string) =>
    (message: string, fields?: Record<string, unknown>): void => {
      lines.push(JSON.stringify({ level, message, fields }));
    };
  return { lines, error: log('error'), warn: log('warn'), info: log('info'), debug: log('debug') };
}

export const windowA: OriginPort = { id: 'c1', windowId: 'a' };
export const windowB: OriginPort = { id: 'c2', windowId: 'b' };

/** A connection config for the store, FakeDriver engine by default. */
export function connectionConfig(
  overrides: Partial<Omit<ConnectionConfig, 'storedSecrets'>> = {},
): Omit<ConnectionConfig, 'storedSecrets'> {
  return {
    id: 'conn-1',
    name: 'Fake',
    engine: 'fake',
    groupId: null,
    order: 0,
    color: null,
    environment: 'development',
    safeMode: 'default',
    host: 'db.internal',
    port: 5432,
    socketPath: null,
    database: 'postgres',
    user: 'alice',
    file: null,
    ssl: { mode: 'disable', caFile: null, certFile: null, keyFile: null },
    ssh: null,
    options: {},
    secretPolicy: {},
    createdAt: '2026-10-01T00:00:00.000Z',
    updatedAt: '2026-10-01T00:00:00.000Z',
    lastUsedAt: null,
    ...overrides,
  };
}

export interface FakeMainOptions {
  status?: { available: boolean; backend: string; weak: boolean };
  /** Fails every decrypt when true. */
  decryptFails?: boolean;
}

/** A main client whose secret storage "encrypts" by prefixing `enc:`; records the plaintexts it was given. */
export function fakeMain(options: FakeMainOptions = {}): { main: MainClient; encrypted: string[] } {
  const status = options.status ?? { available: true, backend: 'keychain', weak: false };
  const encrypted: string[] = [];
  const [client, server] = createMemoryPair();
  createMainServer({
    handlers: {
      'main.secrets.status': () => status,
      'main.secrets.encrypt': ({ plaintext }) => {
        encrypted.push(plaintext);
        return { ciphertext: `enc:${plaintext}` };
      },
      'main.secrets.decrypt': ({ ciphertext }) => {
        if (options.decryptFails || !ciphertext.startsWith('enc:'))
          throw ftError('SECRET_UNAVAILABLE', 'Cannot decrypt');
        return { plaintext: ciphertext.slice(4) };
      },
    },
  }).connect(server);
  return { main: createMainClient(client), encrypted };
}
