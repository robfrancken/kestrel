import type { CapturedBody, CapturedRequest } from '@suite/contracts';

import { redactSecretShapes } from '#core/util/redact';
import { cutUtf8 } from '#core/util/utf8';

// WP 5.18 plan §3.5.1 and §3.5.2: a captured request as an agent gets it, from a finding or from a site's capture.
// Bodies are cut to 8 KiB, and queries and log lines to the first 100 each; `truncated` says what was cut, and
// `counts` keeps the whole numbers. Records were redacted on the way in (capture §5.1) and parsed with the contract's
// schema before they were kept, so they hold its fields only. Only the path is redacted again: capture keeps it as the
// app saw it, and a token in it (a magic link, a password reset) is a secret (review of #440).

export const AGENT_BODY_MAX_BYTES = 8 * 1024;
export const AGENT_QUERIES_MAX = 100;
export const AGENT_LOGS_MAX = 100;

function cutBody(body: CapturedBody | null): { body: CapturedBody | null; cut: boolean } {
  if (body?.text == null) return { body, cut: false };
  const text = cutUtf8(body.text, AGENT_BODY_MAX_BYTES);
  return text === body.text ? { body, cut: false } : { body: { ...body, text, truncated: true }, cut: true };
}

/** A request's path as an agent sees it, in a list or in full: secret shapes redacted. */
export const agentPath = (path: string): string => redactSecretShapes(path);

export function requestForAgent(record: CapturedRequest): CapturedRequest {
  const request = cutBody(record.request.body);
  const response = cutBody(record.response?.body ?? null);
  return {
    ...record,
    path: agentPath(record.path),
    request: { ...record.request, body: request.body },
    response: record.response && { ...record.response, body: response.body },
    queries: record.queries.slice(0, AGENT_QUERIES_MAX),
    logs: record.logs.slice(0, AGENT_LOGS_MAX),
    truncated: {
      body: record.truncated.body || request.cut || response.cut,
      queries: record.truncated.queries || record.queries.length > AGENT_QUERIES_MAX,
      logs: record.truncated.logs || record.logs.length > AGENT_LOGS_MAX,
    },
  };
}
