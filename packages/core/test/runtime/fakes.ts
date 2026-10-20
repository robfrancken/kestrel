import { realpathSync } from 'node:fs';

import {
  suiteError,
  SuiteErrorException,
  type BroadcastEvent,
  type SuiteError,
  type SshConfigHost,
  type SshHop,
  type ConnectionConfig,
  type EventPayload,
  type MainMethods,
  type RoutedEvent,
} from '@suite/contracts';
import { createMainClient, createMainServer, createMemoryPair } from '@suite/rpc';
import type {
  OpenSshKnownHost,
  ResolvedSshHop,
  SshEvent,
  SshSession,
  SshSessionOptions,
  SshTunnel,
  SshTunnelOptions,
} from '@suite/ssh';

import { createSavedPathGrants, type SavedPathGrants } from '#core/files/saved-grants';
import type { SshApi } from '#core/runtime/ssh-api';

import type { EventBus, Logger, MainClient, OriginPort } from '#core/services';
import type { AppStore } from '#core/store/types';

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

/** The saved-path grants on `store` (ROB-121): no file is chosen until a test grants it. */
export const savedGrants = (store: AppStore): SavedPathGrants =>
  createSavedPathGrants({
    store,
    paths: { dataDir: '/nowhere/data', tempDir: '/nowhere/tmp', logsDir: '/nowhere/logs' },
  });

/** The user chose the folder `dir` for a Project or a code run (main's dialog granted it as `project`; ROB-121). */
export function grantProjectFolder(store: AppStore, dir: string): void {
  store.savedPathGrants.put({
    kind: 'project',
    path: realpathSync(dir),
    chosen: dir,
    folderId: null,
    chosenAt: new Date().toISOString(),
  });
}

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
  /** The pre-connect confirmation dialog's answer (default Run). */
  confirmCommand?: boolean;
  /** The "Run a program?" box's answer (default Run). */
  confirmProgram?: boolean;
}

type ConfirmCommandParams = MainMethods['main.confirmCommand']['params'];
type ConfirmProgramParams = MainMethods['main.confirmProgram']['params'];

/**
 * A main client whose secret storage "encrypts" by prefixing `enc:`; records the plaintexts it was given, every
 * pre-connect confirmation and every "Run a program?" box it was asked for.
 */
export function fakeMain(options: FakeMainOptions = {}): {
  main: MainClient;
  encrypted: string[];
  confirmations: ConfirmCommandParams[];
  programs: ConfirmProgramParams[];
} {
  const status = options.status ?? { available: true, backend: 'keychain', weak: false };
  const encrypted: string[] = [];
  const confirmations: ConfirmCommandParams[] = [];
  const programs: ConfirmProgramParams[] = [];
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
          throw suiteError('SECRET_UNAVAILABLE', 'Cannot decrypt');
        return { plaintext: ciphertext.slice(4) };
      },
      'main.confirmCommand': (params) => {
        confirmations.push(params);
        return { confirmed: options.confirmCommand ?? true };
      },
      'main.confirmProgram': (params) => {
        programs.push(params);
        return { confirmed: options.confirmProgram ?? true };
      },
    },
  }).connect(server);
  return { main: createMainClient(client), encrypted, confirmations, programs };
}

export interface FakeTunnel {
  options: SshTunnelOptions;
  closed: boolean;
  state: 'ready' | 'reconnecting' | 'closed';
  /** Sends an SshEvent as the tunnel would. */
  emit(event: SshEvent): void;
}

export interface FakeSshOptions {
  knownHosts?: OpenSshKnownHost[];
  /** The key each hop presents (default `KEY<hop>`). */
  hostKeys?: string[];
  /** Fails the next openTunnel after the hops connect. */
  failWith?: SuiteError | null;
  /** The password every `password` hop of an exec session accepts; any other fails with SSH_AUTH_FAILED. */
  sessionPassword?: string;
}

export interface FakeSession {
  options: SshSessionOptions;
  commands: string[];
  closed: boolean;
}

/**
 * A fake @suite/ssh: known-hosts matching by plain host name, `SHA256:<key>` fingerprints, and tunnels that walk
 * their hops (asking verifyHostKey) and report events like the real package.
 */
export function fakeSsh(
  options: FakeSshOptions = {},
): SshApi & { tunnels: FakeTunnel[]; sessions: FakeSession[]; fail: SuiteError | null } {
  const api = {
    tunnels: [] as FakeTunnel[],
    sessions: [] as FakeSession[],
    fail: options.failWith ?? null,
    resolveHops: (hops: SshHop[]): Promise<ResolvedSshHop[]> =>
      Promise.resolve(
        hops.map((hop) => ({
          host: hop.host ?? hop.alias ?? 'unknown',
          port: hop.port ?? 22,
          user: hop.user ?? 'me',
          auth: hop.auth,
          keyFiles: hop.keyFile ? [hop.keyFile] : [],
          agent: null,
        })),
      ),
    listConfigHosts: (): Promise<SshConfigHost[]> =>
      Promise.resolve([
        {
          alias: 'bastion',
          hostName: 'bastion.example',
          user: 'me',
          port: 22,
          proxyJump: null,
          identityFiles: [],
        },
      ]),
    readOpenSshKnownHosts: () => Promise.resolve(structuredClone(options.knownHosts ?? [])),
    matchKnownHost(
      entries: OpenSshKnownHost[],
      host: string,
      _port: number,
      keyType: string,
      keyBase64: string,
    ) {
      const mine = entries.filter((e) => e.hosts.includes(host) && e.keyType === keyType);
      if (mine.some((e) => e.marker === '@revoked' && e.keyBase64 === keyBase64)) return 'revoked' as const;
      if (mine.some((e) => e.marker === null && e.keyBase64 === keyBase64)) return 'match' as const;
      if (mine.some((e) => e.marker === null)) return 'mismatch' as const;
      return 'unknown' as const;
    },
    fingerprintSha256: (keyBase64: string) => `SHA256:${keyBase64}`,
    /** Walks the hops like openTunnel (host keys, then the password of `password` hops), then runs nothing. */
    async openSshSession(sessionOptions: SshSessionOptions): Promise<SshSession> {
      for (const [hop, resolved] of sessionOptions.hops.entries()) {
        const keyBase64 = options.hostKeys?.[hop] ?? `KEY${hop}`;
        const decision = await sessionOptions.verifyHostKey(hop, {
          host: resolved.host,
          port: resolved.port,
          keyType: 'ssh-ed25519',
          keyBase64,
          fingerprintSha256: `SHA256:${keyBase64}`,
        });
        if (decision === 'reject')
          throw suiteError('SSH_HOST_KEY_UNKNOWN', `Host key for ${resolved.host} rejected`, {
            data: { hop },
          });
        if (resolved.auth === 'password') {
          const password = await sessionOptions.getSecret(hop, 'password').catch(() => null);
          if (password === null || password !== (options.sessionPassword ?? password))
            throw suiteError(
              'SSH_AUTH_FAILED',
              `Authentication failed for ${resolved.user}@${resolved.host}`,
              {
                data: { hop },
              },
            );
        }
      }
      const session: FakeSession = { options: sessionOptions, commands: [], closed: false };
      api.sessions.push(session);
      return {
        exec: (command) => {
          session.commands.push(command);
          return Promise.resolve({ stdout: '', stderr: '', code: 0 });
        },
        spawn: (command) => {
          session.commands.push(command);
          return Promise.reject(suiteError('UNSUPPORTED', 'The fake SSH session does not spawn'));
        },
        close: () => {
          session.closed = true;
          return Promise.resolve();
        },
      };
    },
    async openTunnel(tunnelOptions: SshTunnelOptions): Promise<SshTunnel> {
      const tunnel: FakeTunnel = {
        options: tunnelOptions,
        closed: false,
        state: 'ready',
        emit: (event) => tunnelOptions.onEvent?.(event),
      };
      api.tunnels.push(tunnel);
      for (const [hop, resolved] of tunnelOptions.hops.entries()) {
        tunnel.emit({ type: 'hopConnecting', hop });
        const keyBase64 = options.hostKeys?.[hop] ?? `KEY${hop}`;
        const decision = await tunnelOptions.verifyHostKey(hop, {
          host: resolved.host,
          port: resolved.port,
          keyType: 'ssh-ed25519',
          keyBase64,
          fingerprintSha256: `SHA256:${keyBase64}`,
        });
        const failAt = api.fail?.data?.['hop'];
        if (api.fail && failAt === hop) {
          const error = api.fail;
          api.fail = null;
          throw new SuiteErrorException(error);
        }
        if (decision === 'reject')
          throw suiteError('SSH_HOST_KEY_UNKNOWN', `Host key for ${resolved.host} rejected`, {
            data: { hop },
          });
        tunnel.emit({ type: 'hopConnected', hop, durationMs: 5 });
      }
      if (api.fail) {
        const error = api.fail;
        api.fail = null;
        throw new SuiteErrorException(error);
      }
      const localPort = 40000 + api.tunnels.length;
      tunnel.emit({ type: 'ready', localPort });
      return {
        localHost: '127.0.0.1',
        localPort,
        state: () => tunnel.state,
        close: () => {
          tunnel.closed = true;
          tunnel.state = 'closed';
          return Promise.resolve();
        },
      };
    },
  };
  return api;
}
