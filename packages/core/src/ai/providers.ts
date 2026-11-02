import { AI_BASE_URL_MAX_BYTES, suiteError, type AiProvider, type AiProviderKind } from '@suite/contracts';
import { isLoopback } from '@suite/egress';

import type { AiProviderRecord } from '../store/types';
import type { ProviderClient } from './http';
import { ANTHROPIC } from './providers/anthropic';
import { OPENAI } from './providers/openai';

// AI providers (WP 5.16, plan §3.1.2): where each sends, as the core checks it, and how the renderer sees it. A base
// URL is `https`, or `http` to a loopback host as written; it carries no user name, password, query or fragment, and
// it is saved without a trailing `/`, at most AI_BASE_URL_MAX_BYTES as saved.

export const PROVIDER_CLIENTS: Record<AiProviderKind, ProviderClient> = {
  anthropic: ANTHROPIC,
  openaiCompatible: OPENAI,
};

export interface ProviderTarget {
  /** Normalised: the origin and the path without a trailing `/`. */
  baseUrl: string;
  /** Host and port as the URL writes them, for messages ("Sent to localhost:11434"). */
  host: string;
  hostname: string;
  port: number;
  /** A loopback host: another program on this computer receives what is sent. */
  local: boolean;
}

/** Throws INVALID_INPUT `insecureUrl` for a base URL {brand} doesn't send to. */
export function checkBaseUrl(raw: string): ProviderTarget {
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
  const local = isLoopback(url.hostname);
  const secure = url.protocol === 'https:';
  if (!secure && !(url.protocol === 'http:' && local)) throw insecure();
  if (url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '') throw insecure();
  const baseUrl = `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
  // Checked as saved: `new URL` percent-encodes the path, so a URL that fit as typed can outgrow the limit.
  if (Buffer.byteLength(baseUrl) > AI_BASE_URL_MAX_BYTES)
    throw suiteError('INVALID_INPUT', `A base URL may be at most ${AI_BASE_URL_MAX_BYTES} bytes`, {
      data: { reason: 'insecureUrl' },
    });
  return {
    baseUrl,
    host: url.host,
    hostname: url.hostname,
    port: url.port === '' ? (secure ? 443 : 80) : Number(url.port),
    local,
  };
}

/** The provider as the renderer sees it: never its key, only whether it has one. */
export const providerView = (record: AiProviderRecord, hasKey: boolean): AiProvider => ({
  id: record.id,
  kind: record.kind,
  name: record.name,
  baseUrl: record.baseUrl,
  model: record.model,
  hasKey,
  local: checkBaseUrl(record.baseUrl).local,
});

/**
 * The model a new provider starts with (plan §3.1.2, Q2): the newest listed id containing `sonnet`, else the first
 * listed, else none. `models` is newest first, as listModels gives them; no model id is written into {brand}.
 */
export const pickModel = (models: readonly string[]): string =>
  models.find((model) => model.toLowerCase().includes('sonnet')) ?? models[0] ?? '';
