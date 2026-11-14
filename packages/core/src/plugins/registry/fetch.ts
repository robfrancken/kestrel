import type { EgressPurpose } from '@suite/contracts';
import type { EgressGate } from '@suite/egress';

import { MAX_REGISTRY_BYTES, RegistryError } from './signature';

// Fetching the registry's list (WP 5.2 §3.1): one request for registry.json, admitted only by a one-off rule of its
// own that lasts the fetch, with no redirect followed (approval change 3): any 3xx is a failure, and no other owner's
// rule or loopback admits it. The body is counted while it's read and refused past its cap.

const TIMEOUT_MS = 30_000;
const RULE_MS = 2 * 60 * 1000;

/** The purpose the gate records the fetch under: the ledger lists it under the registry's host. */
export const registryPurpose = (host: string): EgressPurpose => ({
  applet: 'database',
  reason: 'plugin registry',
  source: { kind: 'registry', id: host },
});

/** registry.json's bytes from `url`; RegistryError `network` or `tooLarge` otherwise. */
export async function fetchRegistry(
  url: string,
  deps: { gate: EgressGate; signal: AbortSignal },
): Promise<Uint8Array> {
  const target = new URL(url);
  const host = target.hostname.replace(/^\[|\]$/g, '');
  const port = target.port === '' ? (target.protocol === 'http:' ? 80 : 443) : Number(target.port);
  const purpose = registryPurpose(host);
  // The gate's own clock decides when a rule expires, so this one is set from the real time.
  const rule = deps.gate.allow({
    host,
    port,
    protocol: 'https',
    purpose,
    expiresAt: new Date(Date.now() + RULE_MS).toISOString(),
  });
  const signal = AbortSignal.any([deps.signal, AbortSignal.timeout(TIMEOUT_MS)]);
  try {
    let response: Response;
    try {
      response = await deps.gate.fetch(
        url,
        { signal, headers: { accept: 'application/json', 'accept-encoding': 'identity' } },
        purpose,
        { redirect: 'error', ownRulesOnly: true },
      );
    } catch {
      throw new RegistryError('network', `The driver registry at ${host} couldn't be reached.`);
    }
    if (response.status !== 200) {
      await response.body?.cancel().catch(() => undefined);
      throw new RegistryError('network', `The driver registry at ${host} answered ${response.status}.`);
    }
    const encoding = response.headers.get('content-encoding');
    if (encoding !== null && encoding.trim().toLowerCase() !== 'identity') {
      await response.body?.cancel().catch(() => undefined);
      throw new RegistryError('invalid', `The driver registry at ${host} sent a compressed list.`);
    }
    return await readCapped(response, host);
  } finally {
    rule.revoke();
  }
}

/** The body, counted as it arrives: past MAX_REGISTRY_BYTES it stops reading and fails `tooLarge`. */
async function readCapped(response: Response, host: string): Promise<Uint8Array> {
  const reader = response.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_REGISTRY_BYTES) {
        await reader.cancel().catch(() => undefined);
        throw new RegistryError('tooLarge', 'The driver registry’s list is too large.');
      }
      chunks.push(value);
    }
  } catch (error) {
    if (error instanceof RegistryError) throw error;
    throw new RegistryError('network', `The driver registry at ${host} stopped answering.`);
  }
  return Buffer.concat(chunks);
}
