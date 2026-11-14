import { PassThrough } from 'node:stream';

import { DRIVER_FEATURES, type DriverCapabilities } from '@suite/contracts';
import {
  createMemoryTransportPair,
  createStreamTransport,
  toJsonRpcError,
  type DriverManifest,
  type ProtocolTransport,
} from '@suite/driver-api/protocol';

import { createExternalDescriptor, type RelayOpener } from '#core/external-drivers/adapter/descriptor';
import { manifestFor, memoryHost, type MemoryHost } from './memory-host';

// A driver whose every answer the test writes (WP 5.1 PR 2): the far end of a memory transport, or of a byte stream
// for tests that need raw bytes on the wire. Requests it has no handler for get a default answer that keeps the
// handshake and a session working; everything the host sent is recorded.

export interface Received {
  id?: number;
  method: string;
  params: Record<string, unknown>;
}

type Handler = (params: Record<string, unknown>, id: number) => unknown;

export const SCRIPTED_CAPABILITIES: DriverCapabilities = {
  schemas: true,
  multipleDatabases: true,
  databaseSwitchInSession: false,
  transactionalDdl: true,
  returning: 'full',
  cancel: true,
  explain: true,
  columnReorder: false,
  objectKinds: ['database', 'schema', 'table', 'view'],
  backup: null,
  identifierMaxLength: 63,
  features: DRIVER_FEATURES.filter((feature) => feature !== 'killProcess' && feature !== 'securityDdl'),
};

export const SCRIPTED_MANIFEST = manifestFor({
  engine: 'scripted',
  displayName: 'Scripted',
  capabilities: SCRIPTED_CAPABILITIES,
});

/** The driver's end of the wire: what the host sent, and the answers the test writes. */
export interface ScriptedServer {
  /** What the host sent, in order. */
  received: Received[];
  /** Answers `method` with what `handler` returns (or throws, as a JSON-RPC error). */
  on(method: string, handler: Handler): void;
  /** Sends a message as the driver. */
  send(message: unknown): void;
  notify(method: string, params: unknown): void;
}

export interface ScriptedDriver extends ScriptedServer {
  host: MemoryHost;
  /** Writes raw bytes on the driver's stdout (byte-stream drivers only). */
  write(bytes: string | Uint8Array): void;
  descriptor(openRelay?: RelayOpener): ReturnType<typeof createExternalDescriptor>;
}

/** Answers the host on `driverSide` as `manifest`'s driver: the handshake and a session, unless a test says else. */
export function serveScripted(driverSide: ProtocolTransport, manifest: DriverManifest): ScriptedServer {
  const engine = manifest.engines[0]!;
  const received: Received[] = [];
  let sessions = 0;
  const handlers = new Map<string, Handler>([
    [
      'initialize',
      () => ({
        protocol: '1.0',
        driver: { name: 'Scripted', version: '1.0.0' },
        engines: manifest.engines.map((e) => ({ id: e.info.engine, bulkTables: true })),
      }),
    ],
    [
      'session.open',
      () => ({
        sessionId: `s${++sessions}`,
        server: { version: '1.0', versionNumber: 10000, flavor: null },
        backendId: null,
        capabilities: engine.info.capabilities,
      }),
    ],
    ['session.close', () => ({})],
    ['session.cancel', () => ({})],
    ['shutdown', () => ({})],
  ]);
  driverSide.onMessage((value) => {
    const message = value as { id?: number; method: string; params: Record<string, unknown> };
    received.push(message.id === undefined ? { method: message.method, params: message.params } : message);
    if (message.id === undefined) return;
    const handler = handlers.get(message.method);
    const id = message.id;
    void Promise.resolve()
      .then(() => (handler ? handler(message.params, id) : { __none: true }))
      .then(
        (result) => {
          if ((result as { __none?: true } | undefined)?.__none) return;
          if (result !== undefined) driverSide.send({ jsonrpc: '2.0', id, result });
        },
        (error: unknown) => driverSide.send({ jsonrpc: '2.0', id, error: toJsonRpcError(error) }),
      );
  });
  return {
    received,
    on: (method, handler) => handlers.set(method, handler),
    send: (message) => driverSide.send(message),
    notify: (method, params) => driverSide.send({ jsonrpc: '2.0', method, params }),
  };
}

export function scriptedDriver(options: { manifest?: DriverManifest; bytes?: boolean } = {}): ScriptedDriver {
  const manifest = options.manifest ?? SCRIPTED_MANIFEST;
  const engine = manifest.engines[0]!;
  let hostSide: ProtocolTransport;
  let driverSide: ProtocolTransport;
  let stdout: PassThrough | null = null;
  if (options.bytes) {
    stdout = new PassThrough();
    const stdin = new PassThrough();
    hostSide = createStreamTransport(stdout, stdin);
    driverSide = createStreamTransport(stdin, stdout);
  } else [hostSide, driverSide] = createMemoryTransportPair();

  const server = serveScripted(driverSide, manifest);
  const host = memoryHost(hostSide, manifest);
  return {
    ...server,
    host,
    write(bytes) {
      if (!stdout) throw new Error('Only a byte-stream driver writes raw bytes');
      stdout.write(bytes);
    },
    descriptor: (openRelay = () => Promise.resolve(null)) =>
      createExternalDescriptor(
        engine,
        host,
        { driverId: manifest.id, version: manifest.version },
        { openRelay },
      ),
  };
}

/** Params a scripted session connects with: a loopback host, so no relay is needed. */
export const params = (overrides: Record<string, unknown> = {}) => ({
  host: '127.0.0.1',
  port: 5432,
  socketPath: null,
  user: 'tester',
  password: 'hunter2-canary-password',
  database: 'app',
  file: null,
  ssl: { mode: 'disable' as const, ca: null, cert: null, key: 'tls-key-canary-0123456789', servername: null },
  options: {},
  readOnly: false,
  applicationName: 'TestApp',
  connectTimeoutMs: 5000,
  statementTimeoutMs: null,
  ...overrides,
});
