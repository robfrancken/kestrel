import type { PullToTestReason, ReleaseGateState } from '@suite/contracts';

// How the integration feature shows the core's answers: pill tones, short commits, and the links it may open.

type Tone = 'success' | 'warning' | 'neutral' | 'danger';

export const sha7 = (sha: string): string => sha.slice(0, 7);

/** Home's reason pill: a tested pull request that moved needs the tester again. */
export const REASON_TONES: Record<PullToTestReason, Tone> = {
  newCommits: 'warning',
  baseChanged: 'warning',
  requested: 'neutral',
  testing: 'neutral',
};

export const STATE_TONES: Record<ReleaseGateState, Tone> = {
  approved: 'success',
  changesRequested: 'danger',
  pending: 'neutral',
  stale: 'warning',
  none: 'neutral',
  unknown: 'neutral',
};

/**
 * `url` when it is an https page on `host` with no user info, else null: the approval view links only to the
 * repository's own code host (review Phase 2 plan §3.8), whatever a record or a review carries.
 */
export function hostLink(url: string | null, host: string | undefined): string | null {
  if (url === null || host === undefined) return null;
  try {
    const parsed = new URL(url);
    const own =
      parsed.protocol === 'https:' &&
      parsed.username === '' &&
      parsed.password === '' &&
      parsed.host === host.toLowerCase();
    return own ? parsed.href : null;
  } catch {
    return null;
  }
}
