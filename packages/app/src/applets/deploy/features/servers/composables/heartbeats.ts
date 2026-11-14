import {
  BackupSlugSchema,
  HeartbeatChangeRequestSchema,
  HeartbeatUrlSchema,
  type HeartbeatChangeRequest,
  type ServerHeartbeat,
  type ServerHeartbeatPing,
} from '@suite/contracts';

import { formatDateTime } from '#app/shared/dates';
import type { Translate } from './view';

// The Heartbeats tab's rules (deploy Phase 4 plan §3.5, PR 9): the form as typed, the install request it makes and the
// URL it sets apart, each read with the contract's own schemas so a bad value is refused on its field before anything
// reaches the core. The URL is a secret: no request has a field for it, deploy.heartbeats.setUrl takes it alone, and a
// heartbeat whose URL the core holds needs none typed (Replace types a new one).

/** The form as the user typed it: the interval as text (`''` for none), and the backup it follows (`''` for none). */
export interface HeartbeatDraft {
  slug: string;
  /** The URL to set; `''` keeps the one the core holds. */
  url: string;
  /** An address or localhost: the Server pings its own network (Q10). */
  onMyNetwork: boolean;
  every: string;
  after: string;
}

export type HeartbeatField = 'slug' | 'url' | 'every';
export type HeartbeatInstall = Extract<HeartbeatChangeRequest, { action: 'install' }>;
/** A value the schema refuses, a name another heartbeat has, no URL at all, or an address not said to be local. */
export type HeartbeatProblems = Partial<Record<HeartbeatField, 'invalid' | 'taken' | 'missing' | 'local'>>;

export const blankHeartbeat = (): HeartbeatDraft => ({
  slug: '',
  url: '',
  onMyNetwork: false,
  every: '5',
  after: '',
});

/**
 * What a heartbeat's last ping says (2.63.0): it got through or failed, and a failed backup's ping (to `<url>/fail`)
 * reported the failure or couldn't.
 */
export const pingResult = ({
  ok,
  fail,
}: ServerHeartbeatPing): 'ok' | 'failed' | 'reportedFailure' | 'failureFailed' =>
  fail ? (ok ? 'reportedFailure' : 'failureFailed') : ok ? 'ok' : 'failed';

/** The tab's line for an installed heartbeat: when the Server last pinged and how it went, or that none came yet. */
export const lastPingLine = (t: Translate, { lastPing }: ServerHeartbeat): string =>
  lastPing
    ? t('deploy.server.heartbeats.lastPing', {
        time: formatDateTime(lastPing.at),
        result: t(`deploy.server.heartbeats.pingResult.${pingResult(lastPing)}`),
      })
    : t('deploy.server.heartbeats.noPing');

/** The form for a heartbeat the Server has: never its URL, which the core keeps to itself. */
export const draftOfHeartbeat = (heartbeat: ServerHeartbeat): HeartbeatDraft => ({
  slug: heartbeat.slug,
  url: '',
  onMyNetwork: false,
  every: heartbeat.every === null ? '' : String(heartbeat.every),
  after: heartbeat.after ?? '',
});

/** Why the URL is refused: not a URL the Server can ping, or an address the user hasn't said is on their network. */
function urlProblem(url: string, onMyNetwork: boolean): 'invalid' | 'local' | null {
  if (HeartbeatUrlSchema.safeParse({ secret: url, onMyNetwork }).success) return null;
  return HeartbeatUrlSchema.safeParse({ secret: url, onMyNetwork: true }).success ? 'local' : 'invalid';
}

/**
 * The install request the form says and the URL to set first (null keeps the core's), or each field it gets wrong.
 * `taken` lists the Server's heartbeats: only `editing` keeps its own name.
 */
export function heartbeatRequest(
  draft: HeartbeatDraft,
  taken: readonly string[],
  editing: Pick<ServerHeartbeat, 'slug' | 'urlSet'> | null,
): { request: HeartbeatInstall; url: string | null; onMyNetwork: boolean } | { problems: HeartbeatProblems } {
  const problems: HeartbeatProblems = {};
  const slug = draft.slug.trim();
  if (!BackupSlugSchema.safeParse(slug).success) problems.slug = 'invalid';
  else if (slug !== editing?.slug && taken.includes(slug)) problems.slug = 'taken';
  const url = draft.url.trim();
  if (url === '') {
    if (editing?.urlSet !== true) problems.url = 'missing';
  } else {
    const problem = urlProblem(url, draft.onMyNetwork);
    if (problem !== null) problems.url = problem;
  }
  const parsed = HeartbeatChangeRequestSchema.safeParse({
    area: 'heartbeat',
    action: 'install',
    slug,
    ...(draft.every === '' ? {} : { every: Number(draft.every) }),
    ...(draft.after === '' ? {} : { after: draft.after }),
  });
  if (!parsed.success && parsed.error.issues.some((issue) => issue.path[0] === 'every'))
    problems.every = 'invalid';
  if (!parsed.success || Object.keys(problems).length > 0) return { problems };
  return {
    request: parsed.data as HeartbeatInstall,
    url: url === '' ? null : url,
    onMyNetwork: draft.onMyNetwork,
  };
}
