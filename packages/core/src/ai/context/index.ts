import { randomBytes } from 'node:crypto';

import {
  suiteError,
  type AiBlocked,
  type AiContextPreview,
  type AiRequest,
  type ConnectionConfig,
  type TableStructure,
} from '@suite/contracts';
import { dialectOfEngine } from '@suite/sql-tools';

import { isProtectedConnection } from '#core/runtime/protection';
import type { CoreServices, OriginPort } from '#core/services';
import type { AiProviderRecord } from '#core/store/types';
import { accessBlocked } from '../access';
import { checkBaseUrl } from '../providers';
import { buildContext } from './build';
import { sendableError } from './error';
import { planTables, sendablePlan } from './plan';
import { sendableRows } from './rows';
import { groupTables, namesIn } from './schema';
import { buildStepsContext, type StepsContextInput } from './steps';
import { createContextStore, type StoredContext } from './store';

// ai.context (WP 5.16 plan §3.3): what each action may send, built by the core from opted-in connections only, and
// kept for the window that asked so ai.complete sends exactly what it was shown. Every refusal before anything is
// read is a `blocked` preview with nothing in it: AI off, no provider, no key, no model, a connection not opted in or
// protected since its opt-in, and rows of a protected connection. Rows or a plan of another connection are refused.

export interface ContextDeps {
  services: Pick<CoreServices, 'store' | 'connections' | 'results' | 'drivers'>;
  hasKey(providerId: string): boolean;
  /** The request's tables, from the core's cached introspection (catalog reads, never the request's SQL). */
  tables(
    connectionId: string,
    database: string | null,
    schema: string | null,
    signal: AbortSignal,
  ): Promise<TableStructure[]>;
  /** The connection's user, password and host, and each SSH hop's user and host, to scrub from an error. */
  secrets(config: ConnectionConfig): Promise<string[]>;
  now?: () => number;
}

export interface AiContexts {
  preview(request: AiRequest, origin: OriginPort, signal: AbortSignal): Promise<AiContextPreview>;
  /**
   * Review Phase 3 plan §3.2.4: what asking for test steps would send, through the default provider, kept for
   * `origin`. Always for review (`needsReview`), and never counted as reviewed for anything else.
   */
  stepsPreview(input: StepsContextInput, origin: OriginPort): AiContextPreview;
  /** The stored context for `ai.complete`, once; INVALID_INPUT `staleContext` otherwise. */
  take(hash: string, origin: OriginPort): StoredContext;
  forgetProvider(providerId: string): void;
  forgetOrigin(origin: OriginPort): void;
  /** Turning a connection's access off forgets what was shown for it. */
  forgetConnection(connectionId: string): void;
  forgetAll(): void;
}

/** Why nothing can go to `provider` at all, or null. */
function providerBlocked(deps: ContextDeps, provider: AiProviderRecord | null): AiBlocked | null {
  if (!deps.services.store.ai.state().enabled) return 'aiDisabled';
  if (!provider) return 'noProvider';
  if (provider.kind === 'anthropic' && !deps.hasKey(provider.id)) return 'noKey';
  return provider.model === '' ? 'noModel' : null;
}

/** The first refusal, before anything is read. */
function blockedBefore(
  deps: ContextDeps,
  request: AiRequest,
  provider: AiProviderRecord | null,
): AiBlocked | null {
  const blocked = providerBlocked(deps, provider);
  if (blocked !== null || request.connectionId === null) return blocked;
  return accessBlocked(deps.services, request.connectionId);
}

/** Who a preview would go to: the provider and its host, and its model. */
function shownFor(provider: AiProviderRecord | null) {
  const target = provider && checkBaseUrl(provider.baseUrl);
  return {
    target,
    shown: {
      provider: provider &&
        target && { id: provider.id, name: provider.name, host: target.host, local: target.local },
      model: provider?.model ?? null,
    },
  };
}

/** A preview with nothing in it, and why. */
const blockedPreview = (
  shown: ReturnType<typeof shownFor>['shown'],
  blocked: AiBlocked,
): AiContextPreview => ({
  hash: randomBytes(32).toString('hex'),
  ...shown,
  system: '',
  user: '',
  parts: [],
  estimatedTokens: 0,
  needsReview: false,
  blocked,
});

export function createAiContexts(deps: ContextDeps): AiContexts {
  const { store, results, drivers } = deps.services;
  const contexts = createContextStore(deps.now);

  const providerOf = (providerId: string | null): AiProviderRecord | null => {
    const id = providerId ?? store.ai.state().defaultProviderId;
    return id === null ? null : store.ai.provider(id);
  };
  const connectionOf = (id: string): ConnectionConfig => {
    const config = store.connections.get(id);
    if (!config) throw suiteError('NOT_FOUND', `Connection ${id} not found`);
    return config;
  };
  const engineName = (config: ConnectionConfig): string =>
    drivers.list().find((driver) => driver.engine === config.engine)?.displayName ?? config.engine;

  return {
    async preview(request, origin, signal) {
      const provider = providerOf(request.providerId);
      const { target, shown } = shownFor(provider);
      const config = request.connectionId === null ? null : connectionOf(request.connectionId);
      const empty = (blocked: AiBlocked): AiContextPreview => blockedPreview(shown, blocked);
      const before = blockedBefore(deps, request, provider);
      if (before !== null || !provider || !target) return empty(before ?? 'noProvider');

      const connectionId = config?.id ?? null;
      // A tab without a connection sends no rows.
      if (
        request.rows &&
        (connectionId === null || results.sourceOf(request.rows.resultId)?.connectionId !== connectionId)
      )
        throw suiteError('INVALID_INPUT', 'The rows come from another connection', {
          data: { reason: 'resultMismatch' },
        });
      // Only Why is this slow? sends a plan, and only Fix error an error (review of #477): the rest are dropped unread.
      const plan =
        request.task === 'explainPlan' && request.plan ? sendablePlan(request.plan, connectionId) : null;
      if (request.rows && config && isProtectedConnection(deps.services, config.id))
        return empty('protectedRows');

      const dialect = dialectOfEngine(config?.engine);
      let schema = null;
      if (config) {
        const tables = await deps.tables(config.id, request.database, request.schema, signal);
        const named = new Set([
          ...(request.sql === null ? [] : namesIn(request.sql, dialect)),
          ...(plan ? planTables(plan) : []),
        ]);
        const groups = groupTables(tables, named, request.task === 'generate' ? request.prompt : null);
        schema = { database: request.database, schema: request.schema, groups };
      }
      const rows =
        request.rows &&
        sendableRows(
          results.info(request.rows.resultId).columns,
          results.rows(request.rows.resultId, 0, request.rows.count),
        );
      const error =
        request.task === 'fixError' && request.error
          ? sendableError(request.error, config ? await deps.secrets(config) : [])
          : null;
      const nonce = randomBytes(16).toString('hex');
      const built = buildContext({
        task: request.task,
        prompt: request.prompt,
        engine: config ? engineName(config) : null,
        dialect,
        sql: request.sql,
        error,
        plan,
        schema,
        rows,
        maxTokens: store.settings.get()['ai.maxContextTokens'],
        nonce,
      });
      const needsReview = request.rows !== null || !contexts.reviewed(connectionId, target.host);
      const preview = {
        ...shown,
        system: built.system,
        user: built.user,
        parts: built.parts,
        estimatedTokens: built.estimatedTokens,
        needsReview,
      };
      if (built.tooLarge) return { ...preview, hash: randomBytes(32).toString('hex'), blocked: 'tooLarge' };
      const hash = contexts.keep({
        origin: origin.id,
        providerId: provider.id,
        providerKind: provider.kind,
        baseUrl: provider.baseUrl,
        model: provider.model,
        system: built.system,
        user: built.user,
        reviewKey: needsReview ? contexts.reviewKey(connectionId, target.host) : null,
        connectionId,
        hasRows: request.rows !== null,
      });
      return { ...preview, hash, blocked: null };
    },
    stepsPreview(input, origin) {
      const provider = providerOf(null);
      const { target, shown } = shownFor(provider);
      const blocked = providerBlocked(deps, provider);
      if (blocked !== null || !provider || !target) return blockedPreview(shown, blocked ?? 'noProvider');
      const built = buildStepsContext(
        input,
        store.settings.get()['ai.maxContextTokens'],
        randomBytes(16).toString('hex'),
      );
      const preview = {
        ...shown,
        system: built.system,
        user: built.user,
        parts: built.parts,
        estimatedTokens: built.estimatedTokens,
        needsReview: true,
      };
      if (built.tooLarge) return { ...preview, hash: randomBytes(32).toString('hex'), blocked: 'tooLarge' };
      const hash = contexts.keep({
        origin: origin.id,
        providerId: provider.id,
        providerKind: provider.kind,
        baseUrl: provider.baseUrl,
        model: provider.model,
        system: built.system,
        user: built.user,
        reviewKey: null,
        connectionId: null,
        hasRows: false,
      });
      return { ...preview, hash, blocked: null };
    },
    take: (hash, origin) =>
      contexts.take(
        hash,
        origin.id,
        (id) => store.ai.provider(id),
        // Review of #477, item 1: the context goes only while its connection may still send it.
        ({ connectionId, hasRows }) =>
          connectionId === null ||
          (store.connections.get(connectionId) !== null &&
            accessBlocked(deps.services, connectionId) === null &&
            !(hasRows && isProtectedConnection(deps.services, connectionId))),
      ),
    forgetConnection: (connectionId) => contexts.forgetConnection(connectionId),
    forgetProvider: (providerId) => contexts.forgetProvider(providerId),
    forgetOrigin: (origin) => contexts.forgetOrigin(origin.id),
    forgetAll: () => contexts.forgetAll(),
  };
}
