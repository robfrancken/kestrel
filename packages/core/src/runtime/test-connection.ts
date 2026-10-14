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
import type { DriverRegistry, OriginPort } from '../services';
import type { AppStore } from '../store/types';
import { createTunnelOpener } from './tunnel';
import { effectiveLevel } from './levels';
import { buildConnectParams } from './params';
import type { PromptManager } from './prompts';
import type { RuntimeSecretBroker } from './secrets';
import type { SshApi } from './ssh-api';

export interface ConnectionTesterDeps {
  store: AppStore;
  secrets: RuntimeSecretBroker;
  drivers: DriverRegistry;
  prompts: PromptManager;
  ssh: SshApi;
  egress: EgressGate;
  applicationName: string;
  readFile?: (path: string) => Promise<string>;
}

/** The egress owner of an unsaved draft's test (the Network ledger words it "Testing an unsaved connection"). */
const UNSAVED_DRAFT = 'draft:unsaved';

type DbStep = 'tcp' | 'tls' | 'auth' | 'ready';
const DB_STEPS: DbStep[] = ['tcp', 'tls', 'auth', 'ready'];

/** The step a connect failure belongs to (WP 1.6 item 1, acceptance criterion 8). */
function failedStep(error: SuiteError): DbStep {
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
  draft.ssl.mode !== 'disable' && !info.fields.some((field) => field.key === 'file');

const elapsed = (since: number): number => Math.round(performance.now() - since);

/**
 * `connections.test` (spec 02 §5.4): connects a draft through a temporary tunnel and session, and reports a step
 * per hop, then TCP, TLS, auth and ready. Draft secrets are used as given and never stored; a saved connection's
 * stored secrets fill in what the draft leaves out. Everything opened is closed, whatever happens, and the egress
 * rules the test needed (the draft's host, or its first SSH hop) end with it (suite principles §3.2).
 */
export function createConnectionTester(deps: ConnectionTesterDeps) {
  const { store, secrets, drivers } = deps;
  const readFile = deps.readFile ?? ((path: string) => readFileFromDisk(path, 'utf8'));
  const openTunnel = createTunnelOpener(deps);

  const secretOf = async (
    draft: ConnectionDraft,
    key: SecretKey,
    origin: OriginPort,
    signal?: AbortSignal,
  ): Promise<string | null> => {
    const given = draft.secrets?.[key];
    if (given !== undefined) return given;
    if (draft.id === undefined || !store.connections.get(draft.id)) return null;
    return secrets.get(draft.id, key, origin, signal);
  };

  return {
    async test(draft: ConnectionDraft, origin: OriginPort, signal?: AbortSignal): Promise<TestResult> {
      const descriptor = drivers.get(draft.engine);
      const steps: TestStep[] = [];
      const hops = draft.ssh?.hops ?? [];
      const tls = usesTls(descriptor.info, draft);
      let tunnel: SshTunnel | null = null;
      let session: DriverSession | null = null;
      // A saved connection's test keeps that connection's own rules: these are separate one-offs. Every unsaved draft
      // shares one owner, so testing it again adds to its rows instead of starting new ones.
      const grant = oneOffGrant(deps.egress, connectionOwner(draft.id ?? UNSAVED_DRAFT), 'database');

      const skipRest = (from: number): void => {
        for (const step of DB_STEPS.slice(from)) steps.push({ step, status: 'skipped', durationMs: 0 });
      };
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
        if (hops.length > 0) {
          let current = 0;
          let started = performance.now();
          try {
            ({ tunnel } = await openTunnel({
              config: draft,
              connectionId: draft.id ?? null,
              descriptor,
              origin,
              grant,
              ...(signal ? { signal } : {}),
              getSecret: (hop, kind) =>
                secretOf(
                  draft,
                  kind === 'password' ? `sshPassword:${hop}` : `sshPassphrase:${hop}`,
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

        const started = performance.now();
        if (!tunnel) grant.allow(endpointRules(draft, descriptor.info.defaultPort), EGRESS_REASONS.database);
        try {
          const params = await buildConnectParams(draft, {
            password: await secretOf(draft, 'dbPassword', origin, signal),
            endpoint: tunnel ? { host: tunnel.localHost, port: tunnel.localPort } : null,
            readOnly: effectiveLevel(draft, store.settings.get()).level === 'readOnly',
            settings: store.settings.get(),
            applicationName: deps.applicationName,
            readFile,
            socketFactory: () => deps.egress.socket(grant.purpose(EGRESS_REASONS.database)),
          });
          session = await descriptor.connect(params, signal ?? new AbortController().signal);
        } catch (error) {
          const failure = toSuiteError(error);
          const step = failedStep(failure);
          const at = DB_STEPS.indexOf(step);
          for (const before of DB_STEPS.slice(0, at))
            steps.push({ step: before, status: before === 'tls' && !tls ? 'skipped' : 'ok', durationMs: 0 });
          fail(step, failure, elapsed(started));
          skipRest(at + 1);
          return { ok: false, steps, serverVersion: null };
        }
        steps.push({ step: 'tcp', status: 'ok', durationMs: elapsed(started) });
        steps.push({ step: 'tls', status: tls ? 'ok' : 'skipped', durationMs: 0 });
        steps.push({ step: 'auth', status: 'ok', durationMs: 0 });
        const ready = performance.now();
        try {
          await session.currentDatabase();
        } catch (error) {
          fail('ready', toSuiteError(error), elapsed(ready));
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
