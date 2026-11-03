import { brand } from '@suite/brand';
import { formatDeepLink, type SiteViewTab } from '@suite/contracts';

import type { NotificationInput } from '#mock-core/runtime/notifications';
import { projectView } from '#mock-core/runtime/projects';
import type { MockState } from '#mock-core/runtime/state';
import type { SiteRecord } from './store';

// The twin of the core's sites/notices.ts (UI clarity audit 2, item 24): a crash loop links to the crashing site's
// Logs tab, a branch site's own included (02 §5.bb).

/**
 * The twin of the core's openSiteLink (02 §5.bb): `sites.openSite` for the site's Project environment, naming a branch
 * site by id, at `tab` when given; null for a site without a Project environment.
 */
export function openSiteLink(mock: MockState, record: SiteRecord, tab?: SiteViewTab): string | null {
  const project = record.projectId === null ? undefined : mock.projectRecords.get(record.projectId);
  const view = project && projectView(mock, project);
  if (!view || record.environmentKey === null) return null;
  return formatDeepLink(
    {
      commandId: 'sites.openSite',
      project: view.fileName ?? view.name,
      env: record.environmentKey,
      payload: {
        ...(record.branch === null ? {} : { siteId: record.id }),
        ...(tab === undefined ? {} : { tab }),
      },
    },
    brand.executableName,
  );
}

/** A process that exited five times in two minutes: its link opens the site's Logs tab, which has the last lines. */
export function crashLoopNotice(mock: MockState, record: SiteRecord, key: string): NotificationInput {
  return {
    applet: 'sites',
    level: 'error',
    title: `${record.name}’s ${key} process keeps crashing`,
    body: 'It exited five times in two minutes, so it is no longer restarted. Its last lines are in the site’s Logs tab, which this notification opens. Once it is fixed, restart the process from the site’s Overview.',
    link: openSiteLink(mock, record, 'logs'),
    projectId: record.projectId,
    environmentKey: record.environmentKey,
  };
}
