import {
  CapturedRequestSchema,
  FINDING_MAX_BYTES,
  FINDING_REQUESTS_MAX,
  suiteError,
  type CapturedRequest,
  type ReviewFinding,
} from '@suite/contracts';

import type { CaptureApi } from '#core/capture/api';

// WP 14.14a (the reviews of #366 and #390): a finding's copy of its step's records. RPC checks results only in tests,
// so each record capture returns is parsed again here, and one that fails, or that is another site's, is left out and
// counted with those capture couldn't read. They are kept oldest first, at most FINDING_REQUESTS_MAX; past
// FINDING_MAX_BYTES (200 records of about 4 MiB each could reach 800 MiB) the newest go, counted as omitted. Records are
// sized as they're copied, so the finding never holds more than fits (security review of #393): its whole JSON could
// otherwise pass what JSON.stringify can make, or the core's memory.

/** The bytes of a value's JSON, as the contract measures a finding. */
export const jsonBytes = (value: unknown): number => Buffer.byteLength(JSON.stringify(value));

export interface CopiedRecords {
  requests: CapturedRequest[];
  /** Past FINDING_REQUESTS_MAX; at least one when capture had more in the window than it copied. */
  omitted: number;
  invalid: number;
}

export type RecordsQuery = { siteId: string } & ({ requestIds: string[] } | { since: string; until: string });

export async function copyRecords(
  capture: Pick<CaptureApi, 'forFinding'>,
  query: RecordsQuery,
  signal: AbortSignal,
): Promise<CopiedRecords> {
  const byIds = 'requestIds' in query;
  const answer = await capture.forFinding(
    byIds ? { siteId: query.siteId, requestIds: query.requestIds.slice(0, FINDING_REQUESTS_MAX) } : query,
    signal,
  );
  let invalid = answer.invalid;
  const own: CapturedRequest[] = [];
  for (const record of answer.requests) {
    const parsed = CapturedRequestSchema.safeParse(record);
    if (parsed.success && parsed.data.siteId === query.siteId) own.push(parsed.data);
    else invalid++;
  }
  own.sort((a, b) => a.startedAt.localeCompare(b.startedAt) || a.requestId.localeCompare(b.requestId));
  const past = byIds ? Math.max(0, query.requestIds.length - FINDING_REQUESTS_MAX) : answer.truncated ? 1 : 0;
  const requests: CapturedRequest[] = [];
  // Each record's JSON and the comma after it.
  let bytes = 0;
  for (const record of own.slice(0, FINDING_REQUESTS_MAX)) {
    bytes += jsonBytes(record) + 1;
    if (bytes > FINDING_MAX_BYTES) break;
    requests.push(record);
  }
  return { requests, omitted: past + own.length - requests.length, invalid };
}

/** The finding, its newest records left out (and counted) until its JSON fits FINDING_MAX_BYTES, and its bytes. */
export function fitBytes(finding: ReviewFinding): { finding: ReviewFinding; bytes: number } {
  let bytes = jsonBytes(finding);
  if (bytes <= FINDING_MAX_BYTES) return { finding, bytes };
  const requests = [...finding.requests];
  let omitted = finding.requestsOmitted;
  // Each record's JSON and the comma before it; the count's digits are measured again below.
  while (requests.length > 0 && bytes > FINDING_MAX_BYTES) {
    bytes -= jsonBytes(requests.pop()) + (requests.length > 0 ? 1 : 0);
    omitted++;
  }
  let fitted: ReviewFinding = { ...finding, requests, requestsOmitted: omitted };
  while ((bytes = jsonBytes(fitted)) > FINDING_MAX_BYTES && requests.length > 0) {
    requests.pop();
    fitted = { ...fitted, requests, requestsOmitted: fitted.requestsOmitted + 1 };
  }
  if (bytes > FINDING_MAX_BYTES) throw suiteError('INTERNAL', 'The finding is too large to keep');
  return { finding: fitted, bytes };
}
