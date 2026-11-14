import type { EgressPurpose, EgressSource } from '@suite/contracts';
import type { EgressGate } from '@suite/egress';

import { EGRESS_REASONS, standingGrant, type HostRule } from '../egress';
import type { AiProviderRecord } from '../store/types';
import { checkBaseUrl } from './providers';

// AI providers through the egress gate (WP 5.16, plan §3.2). Each saved provider, loopback ones included, has a rule
// for its host and port under its own owner, `ai:<id>`, only while AI is on. Its calls follow no redirect and are
// admitted by that rule alone: another owner's rule for the same host, or loopback, never lets an AI call through.

export const AI_OWNER_PREFIX = 'ai:';

/** The purpose every AI call and rule carries, but its owner. */
export const AI_PURPOSE = { applet: 'core', reason: EGRESS_REASONS.ai } as const satisfies Omit<
  EgressPurpose,
  'source'
>;

export const aiOwner = (providerId: string): EgressSource => ({
  kind: 'provider',
  id: `${AI_OWNER_PREFIX}${providerId}`,
});

/** The provider an `ai:` owner names; null for every other source (`sites`' probe is a provider too). */
export const providerIdOf = (source: EgressSource): string | null =>
  source.kind === 'provider' && source.id.startsWith(AI_OWNER_PREFIX)
    ? source.id.slice(AI_OWNER_PREFIX.length)
    : null;

/** The provider's rule: its host and port, listed as https, as the gate lists plain loopback http too. */
export function providerRules(baseUrl: string): HostRule[] {
  const { hostname, port } = checkBaseUrl(baseUrl);
  return [{ host: hostname, port, protocol: 'https' }];
}

/** Registers (or replaces) the provider's rule. */
export function allowProvider(gate: EgressGate, provider: Pick<AiProviderRecord, 'id' | 'baseUrl'>): void {
  standingGrant(gate, aiOwner(provider.id), AI_PURPOSE.applet).allow(
    providerRules(provider.baseUrl),
    AI_PURPOSE.reason,
  );
}

export const revokeProvider = (gate: EgressGate, providerId: string): void =>
  gate.revokeOwner(aiOwner(providerId));

/** gate.fetch for one provider: its own rule only, and a redirect is an error. */
export const providerFetch =
  (gate: EgressGate, providerId: string) =>
  (url: string, init: RequestInit): Promise<Response> =>
    gate.fetch(
      url,
      init,
      { ...AI_PURPOSE, source: aiOwner(providerId) },
      { redirect: 'error', ownRulesOnly: true },
    );
