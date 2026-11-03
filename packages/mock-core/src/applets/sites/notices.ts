import { brand } from '@suite/brand';
import { formatDeepLink } from '@suite/contracts';

import type { NotificationInput } from '#mock-core/runtime/notifications';
import { projectView } from '#mock-core/runtime/projects';
import type { MockState } from '#mock-core/runtime/state';
import type { SiteRecord } from './store';

// The twin of the core's sites/notices.ts (UI clarity audit 2, item 24): sites.openSite finds its site through the
// Project environment, so only a main site in one links.

/** A process that exited five times in two minutes: its link opens the site's view, whose Logs tab has the last lines. */
export function crashLoopNotice(mock: MockState, record: SiteRecord, key: string): NotificationInput {
  const project = record.projectId === null ? undefined : mock.projectRecords.get(record.projectId);
  const view = project && projectView(mock, project);
  const link =
    view && record.environmentKey !== null && record.branch === null
      ? formatDeepLink(
          {
            commandId: 'sites.openSite',
            project: view.fileName ?? view.name,
            env: record.environmentKey,
            payload: {},
          },
          brand.executableName,
        )
      : null;
  return {
    applet: 'sites',
    level: 'error',
    title: `${record.name}’s ${key} process keeps crashing`,
    body: 'It exited five times in two minutes, so it is no longer restarted. Its last lines are in the site’s Logs tab.',
    link,
    projectId: record.projectId,
    environmentKey: record.environmentKey,
  };
}
