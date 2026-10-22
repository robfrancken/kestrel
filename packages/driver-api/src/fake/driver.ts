import {
  DRIVER_FEATURES,
  suiteError,
  SuiteErrorException,
  type DriverCapabilities,
  type DriverInfo,
} from '@suite/contracts';

import type { DriverDescriptor } from '../types';
import { createFakeAdmin } from './admin';
import { createFakeDialect } from './dialect';
import { FAKE_SECURITY_CAPABILITIES } from './security';
import { FakeServer, type FakeServerOptions } from './server';
import { FakeSession } from './session';

export interface FakeDriverOptions extends Partial<FakeServerOptions> {
  /** The engine id the descriptor reports. Default 'fake'. */
  engine?: string;
  /** Databases that exist from the start. Default ['postgres']. */
  databases?: string[];
  /**
   * Send one request through ConnectParams.fetch per connect, as an HTTP driver would, so the conformance suite's
   * fetch group can count it. Default false: the core hands every driver the gate's fetch, and a fake reaching for a
   * host no connection names would be refused.
   */
  speaksHttp?: boolean;
}

export interface FakeDriver {
  descriptor: DriverDescriptor;
  /** The in-memory server behind the descriptor: data, latency and failure injection for tests. */
  server: FakeServer;
}

const CAPABILITIES: DriverCapabilities = {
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
  features: [...DRIVER_FEATURES],
  security: FAKE_SECURITY_CAPABILITIES,
};

/**
 * A complete in-memory driver for tests (spec 01 §3, `driver-api`). It behaves like a small Postgres: sessions are
 * bound to one database, transactions are transactional (DDL included), errors carry SQLSTATE codes, statements
 * stream in batches with backpressure, and `cancel` goes through an auxiliary session. It has every optional
 * method of WP 4.1 (plans, server activity, roles and grants) and declares their features. Latency and failures are
 * set through `server`.
 */
export function createFakeDriver(options: FakeDriverOptions = {}): FakeDriver {
  const engine = options.engine ?? 'fake';
  const server = new FakeServer(options);
  const info: DriverInfo = {
    engine,
    displayName: 'Fake',
    icon: 'database',
    defaultPort: null,
    fields: [
      { key: 'database', label: 'Database', kind: 'text', required: true, group: 'main' },
      { key: 'user', label: 'User', kind: 'text', required: false, group: 'main' },
      { key: 'password', label: 'Password', kind: 'password', required: false, group: 'main' },
    ],
    capabilities: CAPABILITIES,
    urlSchemes: ['fake'],
    fileExtensions: [],
  };
  const descriptor: DriverDescriptor = {
    info,
    parseUrl(url) {
      let parsed: URL;
      try {
        parsed = new URL(url);
      } catch {
        throw suiteError('INVALID_INPUT', 'Not a valid URL');
      }
      if (parsed.protocol !== 'fake:') throw suiteError('INVALID_INPUT', `Expected a fake:// URL`);
      const database = decodeURIComponent(parsed.pathname.replace(/^\/+/, '')) || null;
      return {
        draft: { engine, user: parsed.username ? decodeURIComponent(parsed.username) : null, database },
        warnings: parsed.password
          ? ['The password in the URL was ignored; enter it in the password field.']
          : [],
      };
    },
    createDialect: () => createFakeDialect(engine),
    async connect(params, signal) {
      const wait = server.options.latencyMs;
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
      if (signal.aborted) throw suiteError('CANCELLED', 'Connection cancelled');
      // The fake opens no sockets. It takes one from the factory, as a TCP driver would, and destroys it
      // unconnected, so the conformance suite's socketFactory group can count it.
      params.socketFactory?.().destroy();
      // Nor does it speak HTTP. Made with speaksHttp, it sends one request through ConnectParams.fetch, as an HTTP
      // driver would, and ignores the answer, so the conformance suite's fetch group can count it.
      if (options.speaksHttp === true && params.fetch)
        await (await params.fetch('https://fake.invalid/connect', { method: 'POST' })).body?.cancel();
      const failure = server.failures.connect;
      if (failure) {
        server.failures.connect = null;
        throw new SuiteErrorException(failure);
      }
      const { password } = server.options;
      if (password !== null && params.password !== password) {
        throw suiteError('AUTH_FAILED', `password authentication failed for user "${params.user ?? ''}"`, {
          engineCode: '28P01',
        });
      }
      if (params.database !== null && !server.databases.has(params.database)) {
        throw suiteError('DATABASE_NOT_FOUND', `database "${params.database}" does not exist`, {
          engineCode: '3D000',
        });
      }
      return new FakeSession(server, params);
    },
    async cancel(target, connectAux) {
      if (target.backendId === null) return;
      const aux = await connectAux();
      try {
        await aux.execute(`SELECT fake_cancel('${target.backendId}')`, {
          signal: new AbortController().signal,
          batchSize: 1,
          onColumns: () => undefined,
          onRows: () => Promise.resolve(),
        });
      } finally {
        await aux.close();
      }
    },
    capabilitiesFor: () => structuredClone(CAPABILITIES),
    ...createFakeAdmin(server, engine),
  };
  return { descriptor, server };
}
