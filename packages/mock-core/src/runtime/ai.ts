import {
  suiteError,
  type AiAccess,
  type AiProvider,
  type AiProviderDraft,
  type AiStatus,
  type SuiteError,
} from '@suite/contracts';
import type { OriginPort } from '@suite/rpc';

import { CONNECTION_IDS } from '../fixtures/connections';
import { isProtectedConnection } from './protection';
import type { MockState } from './state';

// ai.* emulated (WPs 5.16 and 5.17, 2.42.0; plan §5.2): the core's switch, providers and per-connection access with
// its refusals, providers holding `hasKey` only (the mock never keeps a key). The context and completions are in
// ai-context.ts.

export interface StoredProvider {
  id: string;
  kind: AiProvider['kind'];
  name: string;
  baseUrl: string;
  model: string;
  hasKey: boolean;
}

export interface StoredContext {
  windowId: string;
  providerId: string;
  kind: AiProvider['kind'];
  baseUrl: string;
  model: string;
  /** The canned answer complete streams: the task's, or (2.71.0) review's suggested steps. */
  answer: string;
  prompt: string;
  host: string;
  /** The pair counted as reviewed once this context is sent. */
  reviewKey: string | null;
  estimatedTokens: number;
  expiresAt: number;
}

export interface AiRun {
  runId: string;
  origin: OriginPort;
  providerId: string;
  timers: Set<ReturnType<typeof setTimeout>>;
}

export interface AiState {
  enabled: boolean;
  defaultProviderId: string | null;
  providers: Map<string, StoredProvider>;
  /** Opted-in connections: whether the opt-in was typed while protected (plan §3.3.1). */
  access: Map<string, { confirmedProtected: boolean; updatedAt: string }>;
  contexts: Map<string, StoredContext>;
  /** Pairs of connection (or none) and provider host already sent once (plan §3.3.4). */
  reviewed: Set<string>;
  runs: Map<string, AiRun>;
}

const states = new WeakMap<MockState, AiState>();

export function stateOf(mock: MockState): AiState {
  let state = states.get(mock);
  if (!state) {
    const created: AiState = {
      enabled: false,
      defaultProviderId: null,
      providers: new Map(),
      access: new Map(),
      contexts: new Map(),
      reviewed: new Set(),
      runs: new Map(),
    };
    state = created;
    states.set(mock, created);
    if (mock.scenario.ai) seed(mock, created);
    mock.lifecycle.released.push((origin) => {
      for (const run of [...created.runs.values()]) if (run.origin.id === origin.id) stop(created, run);
      for (const [hash, context] of created.contexts)
        if (context.windowId === origin.id) created.contexts.delete(hash);
    });
    mock.lifecycle.closed.push(() => {
      for (const run of [...created.runs.values()]) stop(created, run);
    });
  }
  return state;
}

/** The `ai` scenario: on, an Anthropic provider with a key and a local Ollama, local-sqlite opted in, and prod-eu
 * opted in before it was protected, so it needs confirming again. */
function seed(mock: MockState, state: AiState): void {
  const anthropic = {
    id: mock.id(),
    kind: 'anthropic',
    name: 'Anthropic',
    baseUrl: 'https://api.anthropic.com',
  } as const;
  state.providers.set(anthropic.id, { ...anthropic, model: 'claude-sonnet-4-5', hasKey: true });
  const ollama = {
    id: mock.id(),
    kind: 'openaiCompatible',
    name: 'Ollama',
    baseUrl: 'http://localhost:11434/v1',
  } as const;
  state.providers.set(ollama.id, { ...ollama, model: 'llama3.1:8b', hasKey: false });
  state.enabled = true;
  state.defaultProviderId = anthropic.id;
  const updatedAt = mock.iso();
  for (const connectionId of [CONNECTION_IDS.localSqlite, CONNECTION_IDS.prodEu])
    if (mock.connections.has(connectionId))
      state.access.set(connectionId, { confirmedProtected: false, updatedAt });
}

const LOOPBACK = /^(localhost|127\.\d{1,3}\.\d{1,3}\.\d{1,3}|\[::1\])$/i;

/** The core's base URL rules (plan §3.1.2): https, or http to loopback; no credentials, query or fragment. */
export function checkedBaseUrl(raw: string): { baseUrl: string; host: string; local: boolean } {
  const insecure = () =>
    suiteError('INVALID_INPUT', 'Use an https address, or http to this computer (localhost)', {
      data: { reason: 'insecureUrl' },
    });
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw insecure();
  }
  const local = LOOPBACK.test(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) throw insecure();
  if (url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '') throw insecure();
  return { baseUrl: raw.endsWith('/') ? raw.slice(0, -1) : raw, host: url.host, local };
}

function view(stored: StoredProvider): AiProvider {
  return { ...stored, local: checkedBaseUrl(stored.baseUrl).local };
}

export function aiStatus(mock: MockState): AiStatus {
  const state = stateOf(mock);
  return {
    enabled: state.enabled,
    defaultProviderId: state.defaultProviderId,
    providers: [...state.providers.values()].map(view),
  };
}

function changed(mock: MockState): AiStatus {
  const status = aiStatus(mock);
  mock.events.broadcast('ai.changed', status);
  return status;
}

export function finish(
  mock: MockState,
  state: AiState,
  run: AiRun,
  outcome: {
    status: 'ok' | 'error' | 'cancelled';
    error?: SuiteError;
    usage?: { inputTokens: number; outputTokens: number };
  },
): void {
  stop(state, run);
  mock.events.toOrigin(run.origin, 'ai.finished', {
    runId: run.runId,
    status: outcome.status,
    error: outcome.error ?? null,
    usage: outcome.usage ?? null,
    truncated: false,
  });
}

function stop(state: AiState, run: AiRun): void {
  for (const timer of run.timers) clearTimeout(timer);
  run.timers.clear();
  state.runs.delete(run.runId);
}

/** Forgets a provider's stored contexts (an edit, a removal, a new key), and with `abort` cancels its runs. */
function forgetProvider(mock: MockState, state: AiState, providerId: string, abort: boolean): void {
  for (const [hash, context] of state.contexts)
    if (context.providerId === providerId) state.contexts.delete(hash);
  if (abort)
    for (const run of [...state.runs.values()])
      if (run.providerId === providerId) finish(mock, state, run, { status: 'cancelled' });
}

export function setAiEnabled(mock: MockState, enabled: boolean): AiStatus {
  const state = stateOf(mock);
  state.enabled = enabled;
  if (!enabled) {
    for (const run of [...state.runs.values()]) finish(mock, state, run, { status: 'cancelled' });
    state.contexts.clear();
  }
  return changed(mock);
}

function providerOf(state: AiState, id: string): StoredProvider {
  const stored = state.providers.get(id);
  if (!stored) throw suiteError('NOT_FOUND', `No AI provider ${id}`);
  return stored;
}

export function saveAiProvider(mock: MockState, draft: AiProviderDraft): AiProvider {
  const state = stateOf(mock);
  const { baseUrl } = checkedBaseUrl(draft.baseUrl);
  const existing = draft.id === undefined ? undefined : providerOf(state, draft.id);
  const id = existing?.id ?? mock.id();
  // A key is bound to where it was meant to go.
  const moved = existing !== undefined && (existing.kind !== draft.kind || existing.baseUrl !== baseUrl);
  const stored = {
    id,
    kind: draft.kind,
    name: draft.name,
    baseUrl,
    model: draft.model,
    hasKey: !moved && (existing?.hasKey ?? false),
  };
  state.providers.set(id, stored);
  // The first provider saved becomes the default; removing the default leaves none until the user picks one.
  if (!existing && state.providers.size === 1) state.defaultProviderId = id;
  if (existing) forgetProvider(mock, state, id, moved);
  changed(mock);
  return view(stored);
}

export function removeAiProvider(mock: MockState, id: string): void {
  const state = stateOf(mock);
  providerOf(state, id);
  forgetProvider(mock, state, id, true);
  state.providers.delete(id);
  if (state.defaultProviderId === id) state.defaultProviderId = null;
  changed(mock);
}

export function setAiKey(mock: MockState, id: string, key: string | null): AiProvider {
  const state = stateOf(mock);
  const stored = providerOf(state, id);
  stored.hasKey = key !== null;
  forgetProvider(mock, state, id, true);
  changed(mock);
  return view(stored);
}

export function setAiDefault(mock: MockState, id: string): AiStatus {
  const state = stateOf(mock);
  providerOf(state, id);
  state.defaultProviderId = id;
  return changed(mock);
}

/** Calls that would reach the network refuse while AI is off. */
export function requireEnabled(state: AiState): void {
  if (!state.enabled)
    throw suiteError('UNSUPPORTED', 'AI is off', {
      hint: 'Turn AI on in Settings → AI.',
      data: { blocked: 'aiDisabled' },
    });
}

/** What each fixture provider lists. */
function modelsOf(stored: StoredProvider): string[] {
  if (stored.kind === 'anthropic') return ['claude-sonnet-4-5', 'claude-haiku-4-5'];
  return checkedBaseUrl(stored.baseUrl).local
    ? ['llama3.1:8b', 'qwen2.5-coder:7b']
    : ['gpt-4.1', 'gpt-4.1-mini'];
}

const keyRefused = (stored: StoredProvider): SuiteError => ({
  code: 'AUTH_FAILED',
  message: `${checkedBaseUrl(stored.baseUrl).host} refused the key`,
  hint: 'Replace the key in Settings → AI.',
  retryable: false,
});

export function testAiProvider(
  mock: MockState,
  id: string,
): { ok: true; models: string[] } | { ok: false; error: SuiteError } {
  const state = stateOf(mock);
  requireEnabled(state);
  const stored = providerOf(state, id);
  return stored.kind === 'anthropic' && !stored.hasKey
    ? { ok: false, error: keyRefused(stored) }
    : { ok: true, models: modelsOf(stored) };
}

export function aiModels(mock: MockState, id: string): { models: string[] } {
  const state = stateOf(mock);
  requireEnabled(state);
  return { models: modelsOf(providerOf(state, id)) };
}

export function accessView(
  mock: MockState,
  connectionId: string,
  stored: { confirmedProtected: boolean; updatedAt: string },
): AiAccess {
  return {
    connectionId,
    needsConfirm: !stored.confirmedProtected && isProtectedConnection(mock, connectionId),
    updatedAt: stored.updatedAt,
  };
}

export function aiAccessList(mock: MockState): AiAccess[] {
  return [...stateOf(mock).access]
    .filter(([connectionId]) => mock.connections.has(connectionId))
    .map(([connectionId, stored]) => accessView(mock, connectionId, stored));
}

export function setAiAccess(
  mock: MockState,
  params: { connectionId: string; enabled: boolean; confirmName?: string | undefined },
): AiAccess | null {
  const config = mock.connection(params.connectionId);
  const state = stateOf(mock);
  if (!params.enabled) {
    state.access.delete(config.id);
    changed(mock);
    return null;
  }
  const guarded = isProtectedConnection(mock, config.id);
  if (guarded && params.confirmName !== config.name)
    throw suiteError(
      'INVALID_INPUT',
      `Type the connection’s name, ${config.name}, to let AI read its schema`,
      {
        data: { reason: 'nameMismatch' },
      },
    );
  const stored = { confirmedProtected: guarded, updatedAt: mock.iso() };
  state.access.set(config.id, stored);
  changed(mock);
  return accessView(mock, config.id, stored);
}
