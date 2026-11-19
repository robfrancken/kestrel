import type { BrowserHost, ReviewCapture, ReviewSession, ReviewStep } from '@suite/contracts';

import { targetAction } from './model';

// The review window's pure parts (review Phase 3 plan §3.1.1, PR 10): which step a capture is for, a blocked host's
// key and service warning, whether a session's target can open in a review window, and a capture as copied text.

/** Ports that look like a database or a service rather than a site (§3.1.4): the strip warns before allowing one. */
export const SERVICE_PORTS: readonly number[] = [3306, 5432, 6379, 8025, 11211, 27017];

/** `host:port`, as the strip's test ids and the blocked list key a host. */
export const hostKey = (host: BrowserHost): string => `${host.host}:${host.port}`;

/** A typed address's host and port, the port defaulting to the scheme's as the core reads it; null if it isn't one. */
export function addressHost(address: string): BrowserHost | null {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return null;
  }
  if (url.hostname === '') return null;
  return {
    host: url.hostname.toLowerCase(),
    port: Number(url.port) || (url.protocol === 'https:' ? 443 : 80),
  };
}

/** The step a capture is for: the one whose row last had the focus, else the first unanswered, else the first. */
export function captureStepId(
  steps: readonly Pick<ReviewStep, 'id' | 'result'>[],
  focused: string | null,
): string | null {
  if (focused !== null && steps.some((step) => step.id === focused)) return focused;
  return (steps.find((step) => step.result === null) ?? steps[0])?.id ?? null;
}

/**
 * Whether the session's target opens in a review window: a URL target main would open (https, or http on loopback
 * with its port), or a branch site that serves. A session that was started over opens none.
 */
export function opensInWindow(session: ReviewSession, siteServes: boolean): boolean {
  if (session.state === 'superseded') return false;
  if (session.target.kind === 'url') return targetAction(session.target.url) === 'open';
  return session.target.kind === 'site' && siteServes;
}

export type CaptureTab = 'console' | 'network';

/** One tab of a capture as plain text, a line per entry, tabs between fields: what Copy puts on the clipboard. */
export function captureText(capture: Pick<ReviewCapture, 'console' | 'network'>, tab: CaptureTab): string {
  if (tab === 'console')
    return capture.console
      .map((entry) =>
        [entry.at, entry.level, entry.text, entry.source ? `${entry.source.url}:${entry.source.line}` : '']
          .join('\t')
          .trimEnd(),
      )
      .join('\n');
  return capture.network
    .map((request) =>
      [
        request.method,
        request.status ?? '',
        request.url,
        request.type,
        request.mime ?? '',
        request.bytes ?? '',
        request.ms === null ? '' : `${request.ms} ms`,
        request.blocked ? 'blocked' : (request.failed ?? ''),
      ]
        .join('\t')
        .trimEnd(),
    )
    .join('\n');
}
