import {
  isSuiteError,
  ReleaseGateResultSchema,
  type ReleaseGateMode,
  type ReleaseGateRequest,
  type ReleaseGateResult,
} from '@suite/contracts';

import type { CoreServices } from '#core/services';

// Review design §3.10 (RV8) and the review Phase 2 plan §3.7: the shared release-gate registry, which deploy (WP 15.8)
// asks before a deploy is approved. An applet adds a provider in `applets/<id>/release-gate.ts`, found at build time as
// handlers are (index.ts), so nothing here imports an applet. It fails safe: a provider that times out, throws or answers
// malformed reads `unknown`, never `approved`, and one whose mode can't be read counts as `required`. The results only
// inform deploy or raise its rung; nothing here can lower one.

export interface ReleaseGateContext {
  services: CoreServices;
  mode: ReleaseGateMode;
  /** Aborts when the caller cancels or the provider's 10 s are up. */
  signal: AbortSignal;
}

export interface ReleaseGateProvider {
  /** The results' `gate`. */
  id: string;
  /** Synchronous (it reads the project file), so a provider that times out still reports its mode; null: off. */
  mode(req: ReleaseGateRequest, services: CoreServices): ReleaseGateMode | null;
  check(req: ReleaseGateRequest, ctx: ReleaseGateContext): Promise<ReleaseGateResult>;
}

export const defineReleaseGate = (provider: ReleaseGateProvider): ReleaseGateProvider => provider;

export interface ReleaseGates {
  /** Every provider's result that applies to the environment, sorted by gate; never throws. */
  check(req: ReleaseGateRequest, signal: AbortSignal): Promise<ReleaseGateResult[]>;
}

/** How long each provider has to answer. */
export const RELEASE_GATE_TIMEOUT_MS = 10_000;

const codeOf = (error: unknown): string => (isSuiteError(error) ? error.code : 'INTERNAL');

const unknown = (gate: string, mode: ReleaseGateMode, why: string): ReleaseGateResult => ({
  gate,
  mode,
  state: 'unknown',
  summary: `${gate}: ${why}`,
  link: null,
  data: {},
});

/** Resolves once `signal` aborts. */
const aborted = (signal: AbortSignal): Promise<typeof ABORTED> =>
  new Promise((resolve) => {
    if (signal.aborted) resolve(ABORTED);
    else signal.addEventListener('abort', () => resolve(ABORTED), { once: true });
  });
const ABORTED = Symbol('aborted');

export function createReleaseGates(providers: ReleaseGateProvider[], services: CoreServices): ReleaseGates {
  const { logger } = services;

  async function run(
    provider: ReleaseGateProvider,
    req: ReleaseGateRequest,
    signal: AbortSignal,
  ): Promise<ReleaseGateResult | null> {
    const { id } = provider;
    let mode: ReleaseGateMode | null;
    try {
      mode = provider.mode(req, services);
    } catch (error) {
      logger.warn("A release gate's mode could not be read", { gate: id, code: codeOf(error) });
      return unknown(id, 'required', `couldn't tell whether it applies (${codeOf(error)})`);
    }
    if (mode === null) return null;

    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(), RELEASE_GATE_TIMEOUT_MS);
    const both = AbortSignal.any([signal, timeout.signal]);
    try {
      const pending = provider.check(req, { services, mode, signal: both });
      // A check that rejects after its time is up is ignored, not left unhandled.
      pending.catch(() => undefined);
      const answer = await Promise.race([pending, aborted(both)]);
      if (answer === ABORTED)
        return unknown(id, mode, timeout.signal.aborted ? 'no answer in 10 s' : 'the check was cancelled');
      const parsed = ReleaseGateResultSchema.safeParse(answer);
      if (!parsed.success || parsed.data.gate !== id || parsed.data.mode !== mode) {
        logger.warn('A release gate answered malformed', { gate: id });
        return unknown(id, mode, 'answered malformed');
      }
      return parsed.data;
    } catch (error) {
      logger.warn('A release gate failed', { gate: id, code: codeOf(error) });
      return unknown(id, mode, `could not be checked (${codeOf(error)})`);
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    async check(req, signal) {
      const results = await Promise.all(providers.map((provider) => run(provider, req, signal)));
      return results
        .filter((result) => result !== null)
        .sort((a, b) => (a.gate < b.gate ? -1 : a.gate > b.gate ? 1 : 0));
    },
  };
}
