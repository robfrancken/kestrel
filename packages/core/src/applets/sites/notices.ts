import type { NotificationInput } from '#core/notifications/service';
import type { AppStore, SiteRecord } from '#core/store/types';
import { openSiteLink } from './router';

// UI clarity audit 2, item 24: a notification links to the place it talks about. A crash loop links to the crashing
// site's Logs tab, a branch site's own included (02 §5.bb).

/**
 * The processes the detection and the recipes name, as the site page says them ("The queue worker", the app's
 * `sites.overview.name.*`), in the middle of a sentence (UI-12 item 6).
 */
const PROCESS_NAMES: Readonly<Record<string, string>> = {
  web: 'web server',
  vite: 'Vite server',
  queue: 'queue worker',
  schedule: 'scheduler',
  reverb: 'Reverb server',
  horizon: 'Horizon',
  dev: 'dev server',
};

/** A process in words ("web server"), or a key of the user's own as it is ("“tail” process"). */
const processInWords = (key: string): string => PROCESS_NAMES[key] ?? `“${key}” process`;

/** A process that exited five times in two minutes: its link opens the site's Logs tab, which has the last lines. */
export function crashLoopNotice(
  record: SiteRecord,
  key: string,
  store: Pick<AppStore, 'projects'>,
): NotificationInput {
  return {
    applet: 'sites',
    level: 'error',
    title: `${record.name}’s ${processInWords(key)} stopped`.slice(0, 200),
    body: 'It exited five times in two minutes, so it is no longer restarted. Its last lines are in the site’s Logs tab, which this notification opens. Once it is fixed, restart the process from the site’s Overview.',
    link: openSiteLink(record, store, 'logs'),
    projectId: record.projectId,
    environmentKey: record.environmentKey,
  };
}
