import type { NotificationInput } from '#core/notifications/service';
import type { AppStore, SiteRecord } from '#core/store/types';
import { openSiteLink } from './router';

// UI clarity audit 2, item 24: a notification links to the place it talks about. sites.openSite takes no site id and
// finds the site through its Project environment, so only a main site in one links; a branch site would open its main
// site instead, and has none until the contract can name a site.

/** A process that exited five times in two minutes: its link opens the site's view, whose Logs tab has the last lines. */
export function crashLoopNotice(
  record: SiteRecord,
  key: string,
  store: Pick<AppStore, 'projects'>,
): NotificationInput {
  return {
    applet: 'sites',
    level: 'error',
    title: `${record.name}’s ${key} process keeps crashing`.slice(0, 200),
    body: 'It exited five times in two minutes, so it is no longer restarted. Its last lines are in the site’s Logs tab.',
    link: record.branch === null ? openSiteLink(record, store) : null,
    projectId: record.projectId,
    environmentKey: record.environmentKey,
  };
}
