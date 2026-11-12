import type { Site } from '@suite/contracts';

import type { FeatureContext, HomeLine, HomeNotice } from '#app/shell/types';
import { useSitesStore } from '../stores/sites';
import { isStarting } from './view';

// The sites applet's row on Home (UI design pass §3, board Home): the window's Project's main site in words ("Running at
// shop.localhost"), and a notice when one stopped unexpectedly, whose button opens its logs. Branch sites are the
// review applet's to tell. Returns the function that removes it.

/** Where a running site answers, without the scheme: "shop.localhost:8180". */
const hostOf = (site: Site): string | null => {
  try {
    return site.url ? new URL(site.url).host : null;
  } catch {
    return null;
  }
};

export function registerHomeTool(ctx: FeatureContext): () => void {
  const store = useSitesStore();
  const t = (key: string, params?: Record<string, unknown>, plural?: number): string =>
    ctx.i18n.t(key, params, plural);
  /** The Project's main sites; null without a Project. */
  const mine = (): Site[] | null =>
    store.projectId === null
      ? null
      : store.sites.filter((site) => site.projectId === store.projectId && site.branch === null);

  const state = (): HomeLine | null => {
    const sites = mine();
    if (sites === null) return null;
    if (sites.length === 0) return { text: t('sites.home.none') };
    const crashed = sites.find((site) => site.runtime.state === 'crashed');
    if (crashed) return { text: t('sites.home.crashed', { name: crashed.name }), tone: 'danger' };
    const running = sites.filter(
      (site) => site.runtime.state === 'running' || site.runtime.state === 'partial',
    );
    const [first] = running;
    if (running.length > 1)
      return { text: t('sites.home.runningMany', { count: running.length }), tone: 'success' };
    if (first) {
      const host = hostOf(first);
      return { text: host ? t('sites.home.runningAt', { host }) : t('sites.home.running'), tone: 'success' };
    }
    const starting = sites.find((site) => isStarting(site.runtime.state));
    if (starting) return { text: t('sites.home.starting', { name: starting.name }), tone: 'warning' };
    return { text: t('sites.home.stopped', { count: sites.length }, sites.length) };
  };

  const notice = (): HomeNotice | null => {
    const crashed = mine()?.find((site) => site.runtime.state === 'crashed');
    return crashed
      ? {
          tone: 'failed',
          text: t('sites.home.crashedNotice', { name: crashed.name }),
          action: {
            label: 'sites.home.showLogs',
            run: () =>
              ctx.commands.execute('sites.openSite', { targetId: crashed.id, payload: { tab: 'logs' } }),
          },
        }
      : null;
  };

  return ctx.home.tool({ applet: 'sites', state, notice });
}
