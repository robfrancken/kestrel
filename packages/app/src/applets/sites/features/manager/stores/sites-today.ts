import { CAPTURE_PAGE_MAX, type CapturedRequestSummary } from '@suite/contracts';
import { defineStore } from 'pinia';
import { shallowRef } from 'vue';

import { manager, tryCore } from '../composables/context';

// The list of sites' "requests today" (board OutSites v2): each listed site's requests since midnight, one page each,
// read when the list shows. A site whose requests can't be read has none.

export interface SiteToday {
  items: CapturedRequestSummary[];
  /** More were recorded today than the page holds. */
  more: boolean;
}

export const useSitesTodayStore = defineStore('sites.manager.today', () => {
  const bySite = shallowRef<ReadonlyMap<string, SiteToday>>(new Map());

  async function load(siteIds: readonly string[], now: Date): Promise<void> {
    const since = new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString();
    const read = await Promise.all(
      siteIds.map(async (siteId) => {
        const page = await tryCore(
          'sites.requests.error.list',
          () =>
            manager().core.capture.requests.list({
              siteId,
              since,
              limit: CAPTURE_PAGE_MAX,
              filter: { hideAssets: true },
            }),
          () => true, // a count the list can do without: no toast
        );
        return [siteId, { items: page?.items ?? [], more: (page?.next ?? null) !== null }] as const;
      }),
    );
    bySite.value = new Map(read);
  }

  return { bySite, load };
});
