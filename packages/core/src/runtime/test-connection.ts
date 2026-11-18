import { readFile as readFileFromDisk } from 'node:fs/promises';

import {
  suiteError,
  SuiteErrorException,
  toSuiteError,
  type ConnectionConfig,
  type ConnectionDraft,
  type DriverInfo,
  type SuiteError,
  type SecretKey,
  type TestResult,
  type TestStep,
} from '@suite/contracts';
import type { DriverSession } from '@suite/driver-api';
import type { EgressGate } from '@suite/egress';
import type { SshTunnel } from '@suite/ssh';

import { driverCloudToken, mintsToken } from '../auth/tokens';
import { connectionOwner, EGRESS_REASONS, endpointRules, oneOffGrant } from '../egress';
import type { SavedPathGrants } from '../files/saved-grants';
import type { DriverRegistry, EventBus, Logger, MainClient, OriginPort } from '../services';
import type { AppStore } from '../store/types';
import { cloudTunnelOf, type CloudTunnels } from '../tunnels/cloud-tunnels';
import type { RuntimeTunnel } from '../tunnels/supervisor';
import { cloudSignIn, signInRules, tokenMessage } from './cloud-session';
import { fileToCreate, requireConnectionFiles, usesFile } from './connection-files';
import { withEndpoint } from './endpoint';
import { secretEndpoint } from './secret-endpoint';
import { serverRouteSecret, withServerRoute } from './server-route';
import { createTunnelOpener } from './tunnel';
import { effectiveLevel } from './levels';
import { buildConnectParams } from './params';
import { maskError, preConnectRunDeps, runPreConnectCommand, type PreConnectSeams } from './pre-connect';
import { unseal } from './sealed';
import type { PromptManager } from './prompts';
import type { RuntimeSecretBroker } from './secrets';
import type { SshApi } from './ssh-api';
import { reapplyReadOnly, runStartupSql, startupRecorder, startupRule } from './startup';

export interface ConnectionTesterDeps {
  store: AppStore;
  secrets: RuntimeSecretBroker;
  drivers: DriverRegistry;
  prompts: PromptManager;
  ssh: SshApi;
  egress: EgressGate;
  applicationName: string;
  /** Main's native dialog, which approves a new or changed pre-connect command (database 1.x amendment 2). */
  main: MainClient;
  /** For a saved connection's startup statements, logged to its console. */
  events: EventBus;
  /** ROB-121: the files the user chose for each use; a test touches only those (connection-files.ts). */
  savedGrants: SavedPathGrants;
  /** WP 5.19: the core's cloud tunnels; a test's tunnel closes with it. */
  cloudTunnels: CloudTunnels;
  logger: Logger;
  readFile?: (path: string) => Promise<string>;
  /** Test seams for the pre-connect command. */
  preConnect?: PreConnectSeams;
}

/** The egress owner of an unsaved draft's test (the Network ledger words it "Testing an unsaved connection"). */
const UNSAVED_DRAFT = 'draft:unsaved';

type DbStep = 'tcp' | 'tls' | 'token' | 'auth' | 'startup' | 'ready';

/** The step a connect failure belongs to (WP 1.6 item 1, acceptance criterion 8). */
function failedStep(error: SuiteError): Exclude<DbStep, 'startup' | 'token'> {
  switch (error.code) {
    case 'CONNECTION_REFUSED':
    case 'CONNECTION_TIMEOUT':
      return 'tcp';
    case 'TLS_ERROR':
      return 'tls';
    case 'AUTH_FAILED':
      return 'auth';
    default:
      return 'ready';
  }
}

/** File-based engines (a `file` field) have no network, so no TLS. */
const usesTls = (info: DriverInfo, draft: ConnectionDraft): boolean =>
  draft.ssl.mode !== 'disable' && !usesFile(info);

const elapsed = (since: number): number => Math.round(performance.now() - since);

const statementCount = (n: number): string => (n === 1 ? '1 statement' : `${n} statements`);

/**
 * `connections.test` (spec 02 §5.4): connects a draft through a temporary tunnel and session, and reports a step
 * per hop, then TCP, TLS, auth and ready. Draft secrets are used as given and never stored; a saved connection's
 * stored secrets fill in what the draft leaves out, but only while the draft keeps the saved endpoint
 * (secret-endpoint.ts): a draft that moves it needs its secrets typed. Everything opened is closed, whatever
 * happens, and the egress rules the test needed (the draft's host, or its first SSH hop) end with it (suite
 * principles §3.2).
 *
 * Database 1.x §7.1: a draft's pre-connect command runs first, as step `preConnect` (confirmed like an opening's;
 * its message is the resolved path), and its output signs this test in; the startup SQL runs after auth, as step
 * `startup`, checked by the startup rule itself (an unsaved draft has no stored connection for the gate). A saved
 * connection's test logs each statement to that connection's console as session `test`, like a session's open; an
 * unsaved draft's logs nothing (there's no console to log to). A draft without them reports neither step. The draft
 * comes from the renderer, so a saved connection's test is read-only when either the draft's level or the stored one
 * is.
 *
 * WP 5.19 §3.8: a cloud tunnel is step `tunnel` (its label and local port), and a cloud sign-in step `token` (whose
 * token, valid until when), which sits between `tls` and `auth` though it's minted before the driver connects. The
 * test mints with a provider of its own, so it never reuses or forgets the open connection's token; its tunnel, its
 * provider and its rules all end with it.
 */
export function createConnectionTester(deps: ConnectionTesterDeps) {
  const { store, secrets, drivers } = deps;
  const readFile = deps.readFile ?? ((path: string) => readFileFromDisk(path, 'utf8'));
  const openTunnel = createTunnelOpener(deps);

  /**
   * A secret the draft gives, else a saved connection's own, stored or asked for, but only while the draft keeps the
   * endpoint it was saved for: the prompt names the saved host, and the stored secret was given for it.
   */
  const secretOf = async (
    draft: ConnectionDraft,
    key: SecretKey,
    info: DriverInfo,
    origin: OriginPort,
    signal?: AbortSignal,
  ): Promise<string | null> => {
    const given = draft.secrets?.[key];
    if (given !== undefined) return given;
    const saved = draft.id === undefined ? null : store.connections.get(draft.id);
    if (!saved || secretEndpoint(saved, info) !== secretEndpoint(draft, info)) return null;
    return secrets.get(saved.id, key, origin, signal);
  };

  const tester = {
    /**
     * `create` lets the driver make a new file (createFile); without it, a draft whose file New… named and nothing has
     * made yet reports ok with no steps and opens nothing (hunt 5, design call 9): Save makes it.
     */
    async test(
      draft: ConnectionDraft,
      origin: OriginPort,
      signal?: AbortSignal,
      { create = false }: { create?: boolean } = {},
    ): Promise<TestResult> {
      const descriptor = drivers.get(draft.engine);
      // ROB-121: before anything runs, the files the user chose for it, by their real paths, for the tunnel and the
      // connect.
      // 2.55.0: a Server's route stands in for the draft's own hops (NOT_FOUND once the Server is gone).
      const files = await requireConnectionFiles(
        withServerRoute(draft, store.servers),
        deps.savedGrants,
        descriptor.info,
      );
      if (!create && (await fileToCreate(files, descriptor.info)) !== null)
        return { ok: true, steps: [], serverVersion: null };
      const steps: TestStep[] = [];
      const hops = files.ssh?.hops ?? [];
      const tls = usesTls(descriptor.info, draft);
      const startupSql = draft.startupSql ?? '';
      const dbSteps: DbStep[] = [
        'tcp',
        'tls',
        ...(mintsToken(draft.auth) ? (['token'] as const) : []),
        'auth',
        ...(startupSql.trim() === '' ? [] : (['startup'] as const)),
        'ready',
      ];
      const cancel = signal ?? new AbortController().signal;
      let tunnel: SshTunnel | RuntimeTunnel | null = null;
      /** A cloud tunnel's life: it ends with the test. */
      const tunnelLife = new AbortController();
      const owner = draft.id ?? UNSAVED_DRAFT;
      const cloudSecret = (read: AbortSignal = cancel) =>
        secretOf(draft, 'cloudSecret', descriptor.info, origin, read);
      let session: DriverSession | null = null;
      /** Who the command's output signs this test in as: local to the test, never in a step, an error or a log. */
      let signIn: { user: string | null; password: string | null } | null = null;
      // A saved connection's test keeps that connection's own rules: these are separate one-offs. Every unsaved draft
      // shares one owner, so testing it again adds to its rows instead of starting new ones.
      const grant = oneOffGrant(deps.egress, connectionOwner(owner), 'database');
      const socketFactory = () => deps.egress.socket(grant.purpose(EGRESS_REASONS.database));
      const tokens = mintsToken(draft.auth)
        ? cloudSignIn(
            { store, main: deps.main, egress: deps.egress, logger: deps.logger },
            {
              secret: cloudSecret,
              grant,
              defaultPort: descriptor.info.defaultPort,
              windowId: origin.windowId,
            },
          )
        : null;
      /** The draft as the provider keys a token: under the saved id, or the unsaved owner. */
      const tokenConfig = { ...files, id: owner } as ConnectionConfig;

      const skipRest = (from: number): void => {
        for (const step of dbSteps.slice(from)) steps.push({ step, status: 'skipped', durationMs: 0 });
      };
      /** An error after the command ran, with its user and password masked (a sign-in error names the user). */
      const masked = (error: unknown): SuiteError =>
        toSuiteError(maskError(error, signIn ? [signIn.user ?? '', signIn.password ?? ''] : []));
      const fail = (step: TestStep['step'], error: SuiteError, durationMs: number, hop?: number): void => {
        steps.push({
          step,
          ...(hop === undefined ? {} : { hop }),
          status: 'error',
          durationMs,
          message: error.message,
          error,
        });
      };

      try {
        const command = draft.preConnect;
        if (command) {
          const started = performance.now();
          try {
            const run = await runPreConnectCommand(
              draft,
              command,
              { signal: cancel, windowId: origin.windowId },
              preConnectRunDeps(deps, descriptor.info.defaultPort),
            );
            if (command.output !== 'none') signIn = { user: run.user, password: run.password };
            steps.push({
              step: 'preConnect',
              status: 'ok',
              durationMs: run.durationMs,
              message: run.program,
            });
          } catch (error) {
            fail('preConnect', toSuiteError(error), elapsed(started));
            for (const [hop] of hops.entries())
              steps.push({ step: 'sshHop', hop, status: 'skipped', durationMs: 0 });
            skipRest(0);
            return { ok: false, steps, serverVersion: null };
          }
        }

        // Its own cloud tunnel, or (B10) the Cloud SQL Auth Proxy its sign-in runs.
        const cloudTunnel = cloudTunnelOf(files);
        if (cloudTunnel) {
          const started = performance.now();
          try {
            const prepared = await deps.cloudTunnels.prepare({
              tunnel: cloudTunnel,
              connectionId: owner,
              windowId: origin.windowId,
              signal: cancel,
              secret: cloudSecret,
              socket: socketFactory,
              waitMs: store.settings.get()['connections.connectTimeoutSeconds'] * 1000,
              onEvent: () => undefined,
              noteHosts: (rules) => {
                for (const rule of rules) deps.egress.noteUse(rule, grant.purpose(EGRESS_REASONS.tunnel));
              },
            });
            grant.allow([...prepared.hosts, ...signInRules(draft.auth)], EGRESS_REASONS.tunnel);
            const opened = await prepared.open(tunnelLife.signal);
            tunnel = opened;
            steps.push({
              step: 'tunnel',
              status: 'ok',
              durationMs: elapsed(started),
              message: [`${prepared.label}, on local port ${opened.localPort}`, prepared.warning]
                .filter(Boolean)
                .join('. '),
            });
          } catch (error) {
            fail('tunnel', toSuiteError(error), elapsed(started));
            skipRest(0);
            return { ok: false, steps, serverVersion: null };
          }
        }

        if (hops.length > 0) {
          let current = 0;
          let started = performance.now();
          try {
            ({ tunnel } = await openTunnel({
              config: files,
              connectionId: draft.id ?? null,
              descriptor,
              origin,
              grant,
              alsoAllow: signInRules(draft.auth),
              ...(signal ? { signal } : {}),
              getSecret:
                serverRouteSecret(secrets, files, origin, signal) ??
                ((hop, kind) =>
                  secretOf(
                    draft,
                    kind === 'password' ? `sshPassword:${hop}` : `sshPassphrase:${hop}`,
                    descriptor.info,
                    origin,
                    signal,
                  )),
              onEvent: (event) => {
                if (event.type === 'hopConnecting') {
                  current = event.hop;
                  started = performance.now();
                }
                if (event.type === 'hopConnected')
                  steps.push({ step: 'sshHop', hop: event.hop, status: 'ok', durationMs: event.durationMs });
              },
            }));
          } catch (error) {
            const failure = toSuiteError(error);
            const hop = typeof failure.data?.['hop'] === 'number' ? failure.data['hop'] : current;
            const reported = steps.findIndex((s) => s.step === 'sshHop' && s.hop === hop);
            if (reported >= 0) steps.splice(reported);
            fail('sshHop', failure, elapsed(started), hop);
            for (let rest = hop + 1; rest < hops.length; rest++)
              steps.push({ step: 'sshHop', hop: rest, status: 'skipped', durationMs: 0 });
            skipRest(0);
            return { ok: false, steps, serverVersion: null };
          }
        }

        const settings = store.settings.get();
        const saved = draft.id === undefined ? null : store.connections.get(draft.id);
        // The stricter of the draft's level and the saved connection's: a draft can't lower it.
        const readOnly = [draft, saved].some(
          (config) => config !== null && effectiveLevel(config, settings).level === 'readOnly',
        );
        if (!tunnel)
          grant.allow(
            [...endpointRules(files, descriptor.info.defaultPort), ...signInRules(draft.auth)],
            EGRESS_REASONS.database,
          );
        /** The `token` step, once minted: reported in its place, between `tls` and `auth`. */
        let tokenStep: TestStep | null = null;
        let token: string | null = null;
        /** The database user the token is for, when the sign-in names one (Redshift, B10). */
        let tokenUser: string | null = null;
        if (tokens) {
          const minting = performance.now();
          try {
            const minted = await tokens.token(tokenConfig, { origin, signal: cancel });
            token = unseal(minted.value);
            tokenUser = minted.user ?? null;
            tokenStep = {
              step: 'token',
              status: 'ok',
              durationMs: elapsed(minting),
              message: tokenMessage(draft, minted),
            };
          } catch (error) {
            steps.push({ step: 'tcp', status: 'skipped', durationMs: 0 });
            steps.push({ step: 'tls', status: 'skipped', durationMs: 0 });
            fail('token', toSuiteError(error), elapsed(minting));
            skipRest(dbSteps.indexOf('token') + 1);
            return { ok: false, steps, serverVersion: null };
          }
        }
        const started = performance.now();
        try {
          // §7.1: while the command provides the password, the draft's and the stored one are never read. Nor with
          // Cloud SQL's proxy, which signs in itself (B10).
          const password = tokens
            ? token
            : signIn
              ? signIn.password
              : draft.auth
                ? null
                : await secretOf(draft, 'dbPassword', descriptor.info, origin, signal);
          const params = await buildConnectParams(
            { ...files, user: tokenUser ?? signIn?.user ?? draft.user },
            {
              password,
              endpoint: tunnel ? { host: tunnel.localHost, port: tunnel.localPort } : null,
              readOnly,
              settings,
              applicationName: deps.applicationName,
              readFile,
              socketFactory,
              // No redirect is followed: a 307 or 308 would send the statement again, to wherever it points.
              fetch: (url, init) =>
                deps.egress.fetch(url, init, grant.purpose(EGRESS_REASONS.database), { redirect: 'error' }),
              ...(tokens && mintsToken(draft.auth) ? { cloudToken: driverCloudToken(draft.auth.kind) } : {}),
            },
          );
          session = await descriptor.connect(params, cancel);
        } catch (error) {
          const named = withEndpoint(
            error,
            { ...draft, port: draft.port ?? descriptor.info.defaultPort },
            tunnel !== null,
          );
          const failure = toSuiteError(maskError(masked(named), token ? [token] : []));
          const step = failedStep(failure);
          const at = dbSteps.indexOf(step);
          // The startup SQL never ran: it needs the session.
          for (const before of dbSteps.slice(0, at))
            steps.push(
              before === 'token' && tokenStep
                ? tokenStep
                : {
                    step: before,
                    status: (before === 'tls' && !tls) || before === 'startup' ? 'skipped' : 'ok',
                    durationMs: 0,
                  },
            );
          fail(step, failure, elapsed(started));
          skipRest(at + 1);
          return { ok: false, steps, serverVersion: null };
        }
        steps.push({ step: 'tcp', status: 'ok', durationMs: elapsed(started) });
        steps.push({ step: 'tls', status: tls ? 'ok' : 'skipped', durationMs: 0 });
        if (tokenStep) steps.push(tokenStep);
        steps.push({ step: 'auth', status: 'ok', durationMs: 0 });
        if (dbSteps.includes('startup')) {
          const startup = performance.now();
          try {
            const dialect = descriptor.createDialect(session.server).sqlToolsDialect;
            const count = await runStartupSql(session, startupSql, {
              dialect,
              check: startupRule(dialect),
              timeoutSeconds: settings['connections.connectTimeoutSeconds'],
              signal: cancel,
              ...(saved ? { record: startupRecorder(deps.events, saved.id, 'test') } : {}),
              // The session connected read-only (above): keep it so between statements, like the opener does.
              ...(readOnly ? { afterEach: reapplyReadOnly(draft.engine, () => true, true) } : {}),
            });
            steps.push({
              step: 'startup',
              status: 'ok',
              durationMs: elapsed(startup),
              message: statementCount(count),
            });
          } catch (error) {
            fail('startup', masked(error), elapsed(startup));
            skipRest(dbSteps.indexOf('ready'));
            return { ok: false, steps, serverVersion: null };
          }
        }
        const ready = performance.now();
        try {
          await session.currentDatabase();
        } catch (error) {
          fail('ready', masked(error), elapsed(ready));
          return { ok: false, steps, serverVersion: null };
        }
        steps.push({ step: 'ready', status: 'ok', durationMs: elapsed(ready) });
        return { ok: true, steps, serverVersion: session.server.version };
      } finally {
        await session?.close().catch(() => undefined);
        await tunnel?.close().catch(() => undefined);
        tunnelLife.abort();
        tokens?.forget(owner);
        grant.end();
      }
    },

    /**
     * Save's part of New… (hunt 5, design call 9): the draft's new file, made by opening it once with its driver, as a
     * test does with `create`. Nothing to do when the draft doesn't ask for it, the file is there, or it was never
     * chosen here (the open refuses that, as before Save made files). A failure throws the failing step's error, so
     * nothing is saved.
     */
    async createFile(draft: ConnectionDraft, origin: OriginPort, signal?: AbortSignal): Promise<void> {
      const { info } = drivers.get(draft.engine);
      const files = await requireConnectionFiles(draft, deps.savedGrants, info).catch(() => null);
      if (files === null || (await fileToCreate(files, info)) === null) return;
      const result = await tester.test(draft, origin, signal, { create: true });
      if (result.ok) return;
      const failure = result.steps.find((step) => step.status === 'error')?.error;
      throw new SuiteErrorException(
        failure ?? suiteError('INTERNAL', `${draft.name}'s database file wasn't created`),
      );
    },
  };
  return tester;
}
