import { randomUUID } from 'node:crypto';

import {
  suiteError,
  toSuiteError,
  type AiAccess,
  type AiContextPreview,
  type AiProvider,
  type AiProviderDraft,
  type AiRequest,
  type AiStatus,
  type SuiteError,
} from '@suite/contracts';

import { connectionSecrets } from '../runtime/connection-secrets';
import { onLifecycle } from '../runtime/lifecycle';
import { runtimeInternals } from '../runtime/internals';
import type { CoreServices, OriginPort } from '../services';
import type { AiProviderRecord } from '../store/types';
import { listAiAccess, setAiAccess } from './access';
import { createAiContexts } from './context';
import type { StepsContextInput } from './context/steps';
import { createAiRuns } from './runs';
import type { StoredContext } from './context/store';
import { allowProvider, providerFetch, revokeProvider } from './egress';
import type { ProviderCall } from './http';
import { aiKeys } from './keys';
import { checkBaseUrl, pickModel, PROVIDER_CLIENTS, providerView } from './providers';

// The AI switch and providers (WP 5.16, plan §3.1–§3.2), held by the core. Off by default; while off, no provider has
// an egress rule and nothing that calls a provider runs. On registers every provider's rule, loopback ones included;
// off revokes them all and aborts every call in flight. Changing a provider's kind or base URL clears its key, since a
// key is bound to where it was meant to go; editing, removing or re-keying a provider aborts its calls and forgets the
// contexts shown for it (plan §3.3.4). A key is read only inside the call that sends it, and the renderer only ever
// learns `hasKey`. Each connection's opt-in and the context are WP 5.16's PR 3 (access.ts, context/), and
// completions its PR 4 (runs.ts).

export interface AiService {
  status(): AiStatus;
  setEnabled(enabled: boolean): AiStatus;
  save(draft: AiProviderDraft): AiProvider;
  remove(id: string): void;
  setKey(id: string, key: string | null): Promise<AiProvider>;
  setDefault(id: string): AiStatus;
  /**
   * Lists the models; a provider that lists none is `{ ok: true, models: [] }`; its error comes back, not thrown.
   * `signal` is the call's: cancelling it, or closing the window, stops the listing.
   */
  test(
    id: string,
    signal?: AbortSignal,
  ): Promise<{ ok: true; models: string[] } | { ok: false; error: SuiteError }>;
  models(id: string, signal?: AbortSignal): Promise<{ models: string[] }>;
  accessList(): AiAccess[];
  setAccess(params: {
    connectionId: string;
    enabled: boolean;
    confirmName?: string | undefined;
  }): AiAccess | null;
  /** The exact text a completion would send, kept for `origin`. */
  context(request: AiRequest, origin: OriginPort, signal: AbortSignal): Promise<AiContextPreview>;
  /** Review Phase 3 plan §3.2.4: what asking for test steps would send, kept for `origin`; always for review. */
  stepsContext(input: StepsContextInput, origin: OriginPort): AiContextPreview;
  /** The stored context for ai.complete, once (INVALID_INPUT `staleContext` otherwise). */
  takeContext(hash: string, origin: OriginPort): StoredContext;
  /**
   * Sends the stored context, once: UNSUPPORTED `aiDisabled` while off, INVALID_INPUT `busy` (the context is kept) or
   * `staleContext`. The answer comes as ai.delta events to `origin`, then one ai.finished.
   */
  complete(hash: string, origin: OriginPort): { runId: string };
  /** NOT_FOUND for a run another window owns. */
  cancel(runId: string, origin: OriginPort): void;
}

const instances = new WeakMap<CoreServices, AiService>();

const aiDisabled = () =>
  suiteError('UNSUPPORTED', 'AI is off', {
    hint: 'Turn AI on in Settings → AI.',
    data: { blocked: 'aiDisabled' },
  });

function createAiService(core: CoreServices): AiService {
  const { store, events } = core;
  const gate = runtimeInternals(core).egress;
  const keys = aiKeys({
    store,
    encrypt: (plaintext) => core.secrets.encrypt(plaintext),
    decrypt: async ({ ciphertext }) => (await core.main.main.secrets.decrypt({ ciphertext })).plaintext,
  });
  const internals = runtimeInternals(core);
  const contexts = createAiContexts({
    services: core,
    hasKey: (providerId) => keys.has(providerId),
    tables: async (connectionId, database, schema, signal) =>
      (await internals.schema.tables(connectionId, database, schema, signal)).items,
    secrets: (config) => connectionSecrets(core, config),
  });
  /** Calls in flight, by provider. */
  const calls = new Map<string, Set<AbortController>>();

  const abortCalls = (providerId: string): void => {
    for (const call of calls.get(providerId) ?? []) call.abort();
  };
  const abortAll = (): void => {
    for (const providerId of calls.keys()) abortCalls(providerId);
  };

  const record = (id: string): AiProviderRecord => {
    const found = store.ai.provider(id);
    if (!found) throw suiteError('NOT_FOUND', `No AI provider ${id}`);
    return found;
  };
  const view = (provider: AiProviderRecord): AiProvider => providerView(provider, keys.has(provider.id));
  const status = (): AiStatus => {
    const state = store.ai.state();
    return { ...state, providers: store.ai.providers().map(view) };
  };
  const changed = (): AiStatus => {
    const now = status();
    events.broadcast('ai.changed', now);
    return now;
  };

  /** A call to the provider, aborted if AI goes off, the provider changes or `signal` aborts while it runs. */
  async function withProvider<T>(
    id: string,
    signal: AbortSignal | undefined,
    work: (call: ProviderCall, provider: AiProviderRecord) => Promise<T>,
  ): Promise<T> {
    if (!store.ai.state().enabled) throw aiDisabled();
    const provider = record(id);
    const controller = new AbortController();
    const running = calls.get(id) ?? new Set();
    calls.set(id, running.add(controller));
    const stop = (): void => controller.abort();
    signal?.addEventListener('abort', stop, { once: true });
    if (signal?.aborted) stop();
    try {
      const key = await keys.read(id);
      if (controller.signal.aborted) throw suiteError('CANCELLED', 'The request was cancelled');
      const target = checkBaseUrl(provider.baseUrl);
      if (provider.kind === 'anthropic' && key === null)
        throw suiteError('AUTH_FAILED', `${target.host} needs a key`, {
          hint: 'Add the key in Settings → AI.',
        });
      return await work(
        {
          baseUrl: provider.baseUrl,
          host: target.host,
          key,
          fetch: providerFetch(gate, id),
          signal: controller.signal,
        },
        provider,
      );
    } finally {
      signal?.removeEventListener('abort', stop);
      running.delete(controller);
      if (running.size === 0) calls.delete(id);
    }
  }

  /**
   * The provider's models; a provider that lists none (404) has none, and a name that echoes the key is dropped, so
   * it can't reach the renderer. A new provider without a model takes one.
   */
  const listModels = (id: string, signal: AbortSignal | undefined): Promise<string[]> =>
    withProvider(id, signal, async (call, provider) => {
      const listed = await PROVIDER_CLIENTS[provider.kind].listModels(call).catch((error: unknown) => {
        if (toSuiteError(error).code === 'NOT_FOUND') return [];
        throw error;
      });
      const { key } = call;
      const models = key === null ? listed : listed.filter((model) => !model.includes(key));
      const now = store.ai.provider(id);
      const picked = pickModel(models);
      if (
        now?.model === '' &&
        picked !== '' &&
        now.kind === provider.kind &&
        now.baseUrl === provider.baseUrl
      ) {
        store.ai.saveProvider({ ...now, model: picked });
        changed();
      }
      return models;
    });

  // Rules exist only while AI is on; this core's first AI call finds them registered.
  if (store.ai.state().enabled) for (const provider of store.ai.providers()) allowProvider(gate, provider);
  const runs = createAiRuns({
    events,
    send(context, onText, signal) {
      // Between complete and here (a tick), AI may have gone off or the provider moved (review of #485): the context
      // goes only where it was shown to go, or nowhere. Once the call is registered, a change aborts it instead.
      const current = store.ai.provider(context.providerId);
      if (
        !store.ai.state().enabled ||
        current?.kind !== context.providerKind ||
        current.baseUrl !== context.baseUrl ||
        current.model !== context.model
      )
        return Promise.reject(suiteError('CANCELLED', 'The provider changed before the request went'));
      return withProvider(context.providerId, signal, (call) =>
        PROVIDER_CLIENTS[context.providerKind].complete(
          { ...call, baseUrl: context.baseUrl },
          {
            model: context.model,
            system: context.system,
            user: context.user,
            maxTokens: store.settings.get()['ai.maxOutputTokens'],
          },
          onText,
        ),
      );
    },
  });
  onLifecycle(core, {
    releaseOrigin(origin) {
      runs.releaseOrigin(origin);
      contexts.forgetOrigin(origin);
    },
    close() {
      runs.abortAll();
      abortAll();
      contexts.forgetAll();
    },
  });

  return {
    status,
    setEnabled(enabled) {
      store.ai.setEnabled(enabled);
      for (const provider of store.ai.providers())
        if (enabled) allowProvider(gate, provider);
        else revokeProvider(gate, provider.id);
      if (!enabled) {
        abortAll();
        contexts.forgetAll();
      }
      return changed();
    },
    save(draft) {
      const { baseUrl } = checkBaseUrl(draft.baseUrl);
      const existing = draft.id === undefined ? null : record(draft.id);
      const id = existing?.id ?? randomUUID();
      const moved = existing !== null && (existing.kind !== draft.kind || existing.baseUrl !== baseUrl);
      if (existing !== null) {
        abortCalls(id);
        contexts.forgetProvider(id);
      }
      if (moved) {
        revokeProvider(gate, id);
        store.ai.setSecret(id, null);
      }
      const saved = store.ai.saveProvider({
        id,
        kind: draft.kind,
        name: draft.name,
        baseUrl,
        model: draft.model,
      });
      if (existing === null && store.ai.providers().length === 1) store.ai.setDefault(id);
      if (store.ai.state().enabled) allowProvider(gate, saved);
      changed();
      return view(saved);
    },
    remove(id) {
      record(id);
      revokeProvider(gate, id);
      abortCalls(id);
      contexts.forgetProvider(id);
      store.ai.removeProvider(id);
      changed();
    },
    async setKey(id, key) {
      const before = record(id);
      await keys.set(id, key);
      const after = record(id);
      // Changed while the key was being sealed: it was meant for where the provider sent before.
      if (after.kind !== before.kind || after.baseUrl !== before.baseUrl) {
        store.ai.setSecret(id, null);
        throw suiteError(
          'CANCELLED',
          'The provider changed while its key was being saved. Set the key again.',
        );
      }
      abortCalls(id);
      contexts.forgetProvider(id);
      changed();
      return view(after);
    },
    setDefault(id) {
      record(id);
      store.ai.setDefault(id);
      return changed();
    },
    async test(id, signal) {
      if (!store.ai.state().enabled) throw aiDisabled();
      record(id);
      try {
        return { ok: true, models: await listModels(id, signal) };
      } catch (error) {
        return { ok: false, error: toSuiteError(error) };
      }
    },
    models: async (id, signal) => ({ models: await listModels(id, signal) }),
    accessList: () => listAiAccess(core),
    setAccess(params) {
      const access = setAiAccess(core, params);
      if (!params.enabled) contexts.forgetConnection(params.connectionId);
      changed();
      return access;
    },
    context: (request, origin, signal) => contexts.preview(request, origin, signal),
    stepsContext: (input, origin) => contexts.stepsPreview(input, origin),
    takeContext: (hash, origin) => contexts.take(hash, origin),
    complete(hash, origin) {
      if (!store.ai.state().enabled) throw aiDisabled();
      // Before the context is taken: a busy window keeps it for its next try.
      runs.ensureRoom(origin);
      return runs.start(contexts.take(hash, origin), origin);
    },
    cancel: (runId, origin) => runs.cancel(runId, origin),
  };
}

/** This core's AI service, made on first use. */
export function aiOf(core: CoreServices): AiService {
  let service = instances.get(core);
  if (!service) {
    service = createAiService(core);
    instances.set(core, service);
  }
  return service;
}
