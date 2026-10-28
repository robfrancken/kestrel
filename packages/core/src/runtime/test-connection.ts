import { readFile as readFileFromDisk } from 'node:fs/promises';

import {
  toSuiteError,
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

import { connectionOwner, EGRESS_REASONS, endpointRules, oneOffGrant } from '../egress';
import type { SavedPathGrants } from '../files/saved-grants';
import type { DriverRegistry, EventBus, MainClient, OriginPort } from '../services';
import type { AppStore } from '../store/types';
import { requireConnectionFiles, usesFile } from './connection-files';
import { secretEndpoint } from './secret-endpoint';
import { createTunnelOpener } from './tunnel';
import { effectiveLevel } from './levels';
import { buildConnectParams } from './params';
import { maskError, preConnectRunDeps, runPreConnectCommand, type PreConnectSeams } from './pre-connect';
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
  readFile?: (path: string) => Promise<string>;
  /** Test seams for the pre-connect command. */
  preConnect?: PreConnectSeams;
}

/** The egress owner of an unsaved draft's test (the Network ledger words it "Testing an unsaved connection"). */
const UNSAVED_DRAFT = 'draft:unsaved';

type DbStep = 'tcp' | 'tls' | 'auth' | 'startup' | 'ready';

/** The step a connect failure belongs to (WP 1.6 item 1, acceptance criterion 8). */
function failedStep(error: SuiteError): Exclude<DbStep, 'startup'> {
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

  return {
    async test(draft: ConnectionDraft, origin: OriginPort, signal?: AbortSignal): Promise<TestResult> {
      const descriptor = drivers.get(draft.engine);
      // ROB-121: before anything runs, the files the user chose for it, by their real paths, for the tunnel and the
      // connect.
      const files = await requireConnectionFiles(draft, deps.savedGrants, descriptor.info);
      const steps: TestStep[] = [];
      const hops = draft.ssh?.hops ?? [];
      const tls = usesTls(descriptor.info, draft);
      const startupSql = draft.startupSql ?? '';
      const dbSteps: DbStep[] =
        startupSql.trim() === ''
          ? ['tcp', 'tls', 'auth', 'ready']
          : ['tcp', 'tls', 'auth', 'startup', 'ready'];
      const cancel = signal ?? new AbortController().signal;
      let tunnel: SshTunnel | null = null;
      let session: DriverSession | null = null;
      /** Who the command's output signs this test in as: local to the test, never in a step, an error or a log. */
      let signIn: { user: string | null; password: string | null } | null = null;
      // A saved connection's test keeps that connection's own rules: these are separate one-offs. Every unsaved draft
      // shares one owner, so testing it again adds to its rows instead of starting new ones.
      const grant = oneOffGrant(deps.egress, connectionOwner(draft.id ?? UNSAVED_DRAFT), 'database');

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
              ...(signal ? { signal } : {}),
              getSecret: (hop, kind) =>
                secretOf(
                  draft,
                  kind === 'password' ? `sshPassword:${hop}` : `sshPassphrase:${hop}`,
                  descriptor.info,
                  origin,
                  signal,
                ),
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
        const started = performance.now();
        if (!tunnel) grant.allow(endpointRules(files, descriptor.info.defaultPort), EGRESS_REASONS.database);
        try {
          // §7.1: while the command provides the password, the draft's and the stored one are never read.
          const password = signIn
            ? signIn.password
            : await secretOf(draft, 'dbPassword', descriptor.info, origin, signal);
          const params = await buildConnectParams(
            { ...files, user: signIn?.user ?? draft.user },
            {
              password,
              endpoint: tunnel ? { host: tunnel.localHost, port: tunnel.localPort } : null,
              readOnly,
              settings,
              applicationName: deps.applicationName,
              readFile,
              socketFactory: () => deps.egress.socket(grant.purpose(EGRESS_REASONS.database)),
              fetch: (url, init) => deps.egress.fetch(url, init, grant.purpose(EGRESS_REASONS.database)),
            },
          );
          session = await descriptor.connect(params, cancel);
        } catch (error) {
          const failure = masked(error);
          const step = failedStep(failure);
          const at = dbSteps.indexOf(step);
          // The startup SQL never ran: it needs the session.
          for (const before of dbSteps.slice(0, at))
            steps.push({
              step: before,
              status: (before === 'tls' && !tls) || before === 'startup' ? 'skipped' : 'ok',
              durationMs: 0,
            });
          fail(step, failure, elapsed(started));
          skipRest(at + 1);
          return { ok: false, steps, serverVersion: null };
        }
        steps.push({ step: 'tcp', status: 'ok', durationMs: elapsed(started) });
        steps.push({ step: 'tls', status: tls ? 'ok' : 'skipped', durationMs: 0 });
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
        grant.end();
      }
    },
  };
}
