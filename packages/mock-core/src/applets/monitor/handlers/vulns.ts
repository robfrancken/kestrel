import {
  MONITOR_FEED_HOSTS,
  MONITOR_VULNS_PAGE_MAX,
  suiteError,
  type MonitorFeed,
  type MonitorVulnFinding,
} from '@suite/contracts';

import { defineMockHandlers } from '#mock-core/runtime/define';
import type { MockState } from '#mock-core/runtime/state';
import { serverChanged } from '../activity';
import { iso } from '../series';
import {
  bySeverity,
  countsOf,
  findingDetail,
  findingsOf,
  rankOf,
  serverLinkOf,
  type Target,
} from '../security';
import { monitorStore } from '../store';
import { allTargets, notFound, pageOf, refused, targetOf, timeOf } from '../views';

// monitor.feeds.* and monitor.vulns.* in the mock (monitor applet design §4.6, §4.15, MON-20 and MON-22; WP 16.9 for
// WP 16.15). Each feed follows its real setting, off by default: off, a refresh is EGRESS_DENIED and there are no
// findings. An ignore is this computer's, or the team's when the finding's server or Project has one.

const SETTING = {
  osv: 'monitor.vulnerabilityData',
  endOfLife: 'monitor.endOfLifeData',
} as const satisfies Record<MonitorFeed, string>;

/** The finding and its target; NOT_FOUND when no target has it (vulnerability data off included). */
function located(mock: MockState, findingId: string): { target: Target; finding: MonitorVulnFinding } {
  for (const target of allTargets(mock)) {
    const finding = findingsOf(mock, target).find((f) => f.findingId === findingId);
    if (finding) return { target, finding };
  }
  return notFound('finding', findingId);
}

/** The Project a team ignore goes in: the server's linked Project, or the Project itself. */
function projectOf(mock: MockState, target: Target): string | null {
  if (target.kind === 'project') return target.projectId;
  return serverLinkOf(mock, target.watched.serverId)?.projectId ?? null;
}

const changed = (mock: MockState, target: Target): void => {
  if (target.kind === 'server') serverChanged(mock, target.watched.serverId);
};

export default defineMockHandlers({
  'monitor.feeds.status': (_params, { mock }) => {
    const { feeds } = monitorStore(mock);
    const status = (feed: MonitorFeed) => ({
      enabled: mock.settings[SETTING[feed]],
      lastRefreshAt: feeds[feed],
      error: null,
    });
    return {
      osv: { ...status('osv'), source: mock.settings['monitor.vulns.source'] },
      endOfLife: status('endOfLife'),
    };
  },

  'monitor.feeds.refresh': ({ feed }, { mock }) => {
    if (!mock.settings[SETTING[feed]]) {
      const offline = feed === 'osv' && mock.settings['monitor.vulns.source'] === 'offline';
      throw suiteError(
        'EGRESS_DENIED',
        `${SETTING[feed]} is off: nothing is requested until it is turned on`,
        {
          data: {
            host: MONITOR_FEED_HOSTS[offline ? 'osvDumps' : feed],
            port: 443,
            applet: 'monitor',
            reason: 'feed',
          },
        },
      );
    }
    monitorStore(mock).feeds[feed] = iso(mock.now().getTime());
  },

  'monitor.vulns.list': ({ serverId, projectId, scope, minSeverity, status, cursor }, { mock }) => {
    const targets =
      serverId !== undefined
        ? [targetOf(mock, { serverId })]
        : projectId !== undefined
          ? [targetOf(mock, { projectId })]
          : allTargets(mock);
    const all = targets.flatMap((target) => findingsOf(mock, target)).sort(bySeverity);
    const floor = minSeverity === undefined ? Number.POSITIVE_INFINITY : rankOf(minSeverity);
    const listed = all.filter(
      (finding) =>
        (scope === undefined || finding.scope === scope) &&
        rankOf(finding.severity) <= floor &&
        (status === undefined || finding.status === status),
    );
    const { page, nextCursor } = pageOf(listed, cursor, MONITOR_VULNS_PAGE_MAX);
    return { findings: page, counts: countsOf(all), nextCursor };
  },

  'monitor.vulns.get': ({ findingId }, { mock }) => {
    const { target } = located(mock, findingId);
    return findingDetail(mock, target, findingId) ?? notFound('finding', findingId);
  },

  'monitor.vulns.ignore': ({ findingId, reason, until, team }, { mock }) => {
    const { target, finding } = located(mock, findingId);
    const now = mock.now().getTime();
    if (until !== undefined && timeOf(until) <= now) refused('invalidRange', 'An ignore ends in the future');
    if (team && projectOf(mock, target) === null)
      refused(
        'noProject',
        `${finding.primaryId} can only be ignored on this computer: its server isn't linked to a Project`,
      );
    monitorStore(mock).ignores.set(findingId, { reason, until: until ?? null, team, at: iso(now) });
    changed(mock, target);
  },

  'monitor.vulns.unignore': ({ findingId }, { mock }) => {
    const { target } = located(mock, findingId);
    monitorStore(mock).ignores.delete(findingId);
    changed(mock, target);
  },
});
