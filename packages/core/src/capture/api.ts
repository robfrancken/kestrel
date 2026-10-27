import type { CapturedRequest } from '@suite/contracts';

import type { CoreServices } from '#core/services';
import { captureService } from './service';

// Capture and snapshot design §8.3: what `review` copies into a finding, so capture's 24 hours never take a finding's
// evidence. The records are joined and redacted as stored.

export interface CaptureApi {
  /** The joined, redacted records: by ids (the review window's), or a site and a time window; at most 200. */
  forFinding(
    query: { siteId: string; requestIds?: string[]; since?: string; until?: string },
    signal: AbortSignal,
  ): Promise<{ requests: CapturedRequest[]; truncated: boolean }>;
}

export function captureApi(core: CoreServices): CaptureApi {
  return { forFinding: (query, signal) => captureService(core).forFinding(query, signal) };
}
