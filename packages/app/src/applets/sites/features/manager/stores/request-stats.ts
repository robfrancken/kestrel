import { CAPTURE_PAGE_MAX, type CapturedRequestSummary } from '@suite/contracts';
import { defineStore } from 'pinia';
import { shallowRef } from 'vue';

import type { FeatureContext } from '#app/shell/types';
import { manager, tryCore } from '../composables/context';

// The shown site's newest recorded requests for its Overview's numbers and the Requests tab's count (board OutSite v2):
// one page, unfiltered but for assets, read while the site shows and again when the core records more. The Requests
// tab keeps its own filtered list (stores/requests.ts).

export const useRequestStatsStore = defineStore('sites.manager.requestStats', () => {
  const siteId = shallowRef<string | null>(null);
  const items = shallowRef<CapturedRequestSummary[]>([]);
  /** More requests are recorded than the page holds. */
  const more = shallowRef(false);

  async function load(id: string): Promise<void> {
    if (siteId.value !== id) {
      siteId.value = id;
      items.value = [];
      more.value = false;
    }
    const page = await tryCore('sites.requests.error.list', () =>
      manager().core.capture.requests.list({
        siteId: id,
        limit: CAPTURE_PAGE_MAX,
        filter: { hideAssets: true },
      }),
    );
    if (page === undefined || siteId.value !== id) return;
    items.value = page.items;
    more.value = page.next !== null;
  }

  function hide(): void {
    siteId.value = null;
    items.value = [];
    more.value = false;
  }

  function listen(ctx: FeatureContext): () => void {
    return ctx.core.on('capture.requests.added', ({ siteId: id }) => {
      if (id === siteId.value) void load(id);
    });
  }

  return { siteId, items, more, load, hide, listen };
});
