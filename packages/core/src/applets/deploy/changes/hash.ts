import { createHash } from 'node:crypto';

import type { RiskClass, ServerChangeRequest, ServerOperation } from '@suite/contracts';

// A change set's hash (deploy Phase 2 plan §3.1 step 6): what the approval binds. SHA-256 of canonical JSON over the
// applet, the Server, the request, every field of every operation in order, the risk class and the change set's own
// `createdAt`, so every change set, a fresh one of the same changes too, has its own. Each change set's random salt goes
// first (review of #293): the hash a job record keeps confirms no guess of what it covers (a Let's Encrypt email), and
// nothing needs the salt again, as apply compares the hash the core made.

/** JSON with every object's keys sorted, at every depth; undefined members are left out, as JSON.stringify does. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item ?? null)).join(',')}]`;
  if (value !== null && typeof value === 'object')
    return `{${Object.keys(value)
      .sort()
      .filter((key) => (value as Record<string, unknown>)[key] !== undefined)
      .map((key) => `${JSON.stringify(key)}:${canonicalJson((value as Record<string, unknown>)[key])}`)
      .join(',')}}`;
  return JSON.stringify(value);
}

export function changeSetHash(
  facts: {
    serverId: string;
    request: ServerChangeRequest;
    operations: readonly ServerOperation[];
    riskClass: RiskClass;
    createdAt: string;
  },
  salt: string,
): string {
  return createHash('sha256')
    .update(salt, 'utf8')
    .update('\0')
    .update(canonicalJson({ applet: 'deploy', ...facts }), 'utf8')
    .digest('hex');
}
