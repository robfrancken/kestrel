import type { RoutedEvent } from '@suite/contracts';
import { createEgressGate, memoryLedgerSink, type EgressGate } from '@suite/egress';
import type { AccountKind } from '@suite/contracts';
import { startFakeGitHub, type FakeGitHub, type FakeGitHubOptions } from '@suite/fake-github';
import { startFakeGitLab, type FakeGitLab } from '@suite/fake-gitlab';

import { useTestGitHub, useTestGitLab } from '#core/accounts/hosts';
import { createAccountsService, type AccountsDeps, type AccountsService } from '#core/accounts/service';
import type { EventBus, Logger, OriginPort } from '#core/services';
import { createMemoryStore } from '#core/store/memory';
import type { AppStore } from '#core/store/types';

// WP 14.2's tests: an accounts service on a memory store and a real egress gate, against the fake GitHub
// (test/fake-github) and, from review Phase 3, the fake GitLab (test/fake-gitlab), with every event and log line kept
// for assertions.

export interface Logged {
  level: string;
  message: string;
  fields?: Record<string, unknown>;
}

export interface Harness {
  fake: FakeGitHub;
  /** The fake GitLab, serving gitlab.com (review Phase 3 plan §3.3.7). */
  gitlab: FakeGitLab;
  service: AccountsService;
  store: AppStore;
  gate: EgressGate;
  origin: OriginPort;
  broadcasts: { event: string; payload: unknown }[];
  routed: { origin: OriginPort; event: RoutedEvent; payload: unknown }[];
  logs: Logged[];
  /** How long each device-flow wait asked for, in ms. */
  sleeps: number[];
  close(): Promise<void>;
}

export const origin = (id = 'w1'): OriginPort => ({ id }) as OriginPort;

/** A stand-in for main's safeStorage: reversible, and never the plaintext. */
export const testSecrets: AccountsDeps['secrets'] = {
  encrypt: (plaintext) =>
    Promise.resolve({ ciphertext: `enc:${Buffer.from(plaintext).toString('base64')}`, backend: 'test' }),
  decrypt: ({ ciphertext }) => Promise.resolve(Buffer.from(ciphertext.slice(4), 'base64').toString('utf8')),
};

export async function harness(
  options: FakeGitHubOptions &
    Partial<Pick<AccountsDeps, 'secrets' | 'now' | 'sleep'>> & { store?: AppStore } = {},
): Promise<Harness> {
  const fake = await startFakeGitHub(options);
  useTestGitHub(fake.url);
  const gitlab = await startFakeGitLab({ intervalSeconds: options.intervalSeconds ?? 1 });
  useTestGitLab(gitlab.url);
  const store = options.store ?? createMemoryStore();
  const gate = createEgressGate({ sink: memoryLedgerSink() });
  const broadcasts: Harness['broadcasts'] = [];
  const routed: Harness['routed'] = [];
  const logs: Logged[] = [];
  const sleeps: number[] = [];
  const events: EventBus = {
    broadcast: (event, payload) => broadcasts.push({ event, payload }),
    toOrigin: (to, event, payload) => routed.push({ origin: to, event, payload }),
  };
  const log =
    (level: string) =>
    (message: string, fields?: Record<string, unknown>): void => {
      logs.push({ level, message, ...(fields ? { fields } : {}) });
    };
  const logger: Logger = { error: log('error'), warn: log('warn'), info: log('info'), debug: log('debug') };
  const service = createAccountsService({
    store,
    gate,
    events,
    logger,
    secrets: options.secrets ?? testSecrets,
    ...(options.now ? { now: options.now } : {}),
    sleep:
      options.sleep ??
      ((ms, signal) => {
        sleeps.push(ms);
        return signal.aborted
          ? Promise.reject(new Error('aborted'))
          : new Promise((resolve) => setTimeout(resolve, 1));
      }),
  });
  return {
    fake,
    gitlab,
    service,
    store,
    gate,
    origin: origin(),
    broadcasts,
    routed,
    logs,
    sleeps,
    async close() {
      service.close();
      useTestGitHub(null);
      useTestGitLab(null);
      await Promise.all([fake.close(), gitlab.close()]);
    },
  };
}

/** The sign-in's states, in order, as the asking window saw them. */
export const signInStates = (h: Harness, flowId: string): { state: string; accountId?: string }[] =>
  h.routed
    .map((r) => r.payload as { flowId: string; state: string; accountId?: string })
    .filter((p) => p.flowId === flowId);

/** Waits until the flow ended (any state but waiting and slowDown). */
export async function settled(
  h: Harness,
  flowId: string,
  timeoutMs = 5_000,
): Promise<{ state: string; accountId?: string }> {
  const started = Date.now();
  for (;;) {
    const last = signInStates(h, flowId).at(-1);
    if (last && last.state !== 'waiting' && last.state !== 'slowDown') return last;
    if (Date.now() - started > timeoutMs) throw new Error(`Sign-in ${flowId} didn't end`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/** Signs in through the device flow (GitHub's unless `kind` says otherwise) and returns the account id. */
export async function signIn(
  h: Harness,
  params: { kind?: AccountKind; clientId?: string; memoryOnly?: boolean } = {},
): Promise<string> {
  const flow = await h.service.startSignIn({ kind: 'github', ...params }, h.origin);
  const end = await settled(h, flow.flowId);
  if (end.state !== 'done' || end.accountId === undefined) throw new Error(`Sign-in ended ${end.state}`);
  return end.accountId;
}
