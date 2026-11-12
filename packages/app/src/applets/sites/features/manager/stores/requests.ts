import {
  CAPTURE_PAGE_MAX,
  type CapturedRequest,
  type CapturedRequestSummary,
  type CaptureModeState,
} from '@suite/contracts';
import { defineStore } from 'pinia';
import { shallowRef } from 'vue';

import type { FeatureContext } from '#app/shell/types';
import { manager, tryCore } from '../composables/context';
import { pickExportFolder } from '../composables/pick';
import { isRequestId } from '../composables/requests';
import { useManagerUiStore } from './ui';

// The request inspector (capture and snapshot design §8.4): the shown site's recorded requests, newest first, a page
// at a time, kept current by capture.requests.added; the request shown whole; and the site's capture mode. This store
// turns recording off or back to requests only; recording the app side is the press component's alone, the only
// code that says the user read the explanation (RecordAppPress.vue).

export interface RequestFilter {
  text: string;
  status: 'all' | 'ok' | 'error';
  hasErrors: boolean;
  hideAssets: boolean;
}

const PAGE = 100;

export const useRequestsStore = defineStore('sites.manager.requests', () => {
  const siteId = shallowRef<string | null>(null);
  const items = shallowRef<CapturedRequestSummary[]>([]);
  const next = shallowRef<string | null>(null);
  const dropped = shallowRef(0);
  const loaded = shallowRef(false);
  const filter = shallowRef<RequestFilter>({ text: '', status: 'all', hasErrors: false, hideAssets: true });
  const detail = shallowRef<CapturedRequest | null>(null);
  const mode = shallowRef<CaptureModeState | null>(null);

  const core = () => manager().core.capture;
  const query = (id: string, cursor: string | null) => {
    const { text, status, hasErrors, hideAssets } = filter.value;
    return {
      siteId: id,
      limit: PAGE,
      filter: {
        hideAssets,
        ...(text.trim() === '' ? {} : { text: text.trim().slice(0, 256) }),
        ...(status === 'all' ? {} : { status }),
        ...(hasErrors ? { hasErrors: true } : {}),
      },
      ...(cursor === null ? {} : { cursor }),
    };
  };

  async function readMode(id: string): Promise<void> {
    const found = await tryCore('sites.requests.error.mode', () => core().mode.get({ siteId: id }));
    if (found !== undefined && siteId.value === id) mode.value = found;
  }

  /** The site's first page, its mode, and nothing shown yet when the site changed. */
  async function load(id: string): Promise<void> {
    if (siteId.value !== id) {
      siteId.value = id;
      items.value = [];
      detail.value = null;
      mode.value = null;
      loaded.value = false;
    }
    const page = await tryCore('sites.requests.error.list', () => core().requests.list(query(id, null)));
    if (page === undefined || siteId.value !== id) return;
    items.value = page.items;
    next.value = page.next;
    dropped.value = page.dropped;
    loaded.value = true;
    await readMode(id);
  }

  async function more(): Promise<void> {
    const id = siteId.value;
    const cursor = next.value;
    if (id === null || cursor === null) return;
    const page = await tryCore('sites.requests.error.list', () => core().requests.list(query(id, cursor)));
    if (page === undefined || siteId.value !== id) return;
    items.value = [...items.value, ...page.items];
    next.value = page.next;
  }

  function setFilter(patch: Partial<RequestFilter>): void {
    filter.value = { ...filter.value, ...patch };
    if (siteId.value !== null) void load(siteId.value);
  }

  async function select(requestId: string): Promise<void> {
    const id = siteId.value;
    const found = await tryCore('sites.requests.error.get', () => core().requests.get({ requestId }));
    // The core answers the first site that has the id (review of #366): only the site on screen's is shown.
    if (found !== undefined && found.siteId === id && siteId.value === id) detail.value = found;
  }

  async function clear(): Promise<void> {
    const id = siteId.value;
    if (id === null) return;
    const done = await tryCore('sites.requests.error.clear', async () => {
      await core().requests.clear({ siteId: id });
      return true;
    });
    if (done) {
      detail.value = null;
      await load(id);
    }
  }

  /**
   * Export… (capture design §8.2): the requests shown, at most a page of them, as one NDJSON file, redacted as stored,
   * in a folder the user picks. A folder main's dialog didn't grant (`notChosen`) says nothing more.
   */
  async function exportShown(): Promise<void> {
    const requestIds = items.value.slice(0, CAPTURE_PAGE_MAX).map((item) => item.requestId);
    if (requestIds.length === 0) return;
    const ctx = manager();
    const path = await pickExportFolder(ctx);
    if (path === null) return;
    const done = await tryCore(
      'sites.requests.error.export',
      () => core().export({ requestIds, path }),
      (error) => error.code === 'INVALID_INPUT' && error.data?.['reason'] === 'notChosen',
    );
    if (done === undefined) return;
    ctx.toasts.show({
      kind: 'success',
      title: ctx.i18n.t('sites.requests.export.done'),
      description: done.file,
      ...(ctx.platform.isElectron
        ? {
            action: {
              label: ctx.i18n.t('sites.requests.export.showInFolder'),
              run: () => ctx.platform.showItemInFolder(done.file),
            },
          }
        : {}),
    });
  }

  /** Off, or back to requests only (which stops the app side). */
  async function setMode(id: string, next: 'off' | 'http'): Promise<void> {
    const done = await tryCore('sites.requests.error.mode', async () => {
      await core().mode.set({ siteId: id, mode: next });
      return true;
    });
    if (done) await readMode(id);
  }

  /** sites.openRequest (workflow 6): the request's site, its Requests tab, the request; "not found" otherwise. */
  async function open(requestId: string): Promise<void> {
    const ctx = manager();
    const notFound = () =>
      ctx.toasts.show({
        kind: 'info',
        title: ctx.i18n.t('sites.requests.notFound'),
        description: ctx.i18n.t('sites.requests.notFoundHint'),
      });
    if (!isRequestId(requestId)) return notFound();
    const found = await tryCore(
      'sites.requests.error.get',
      () => core().requests.get({ requestId }),
      (failure) => {
        if (failure.code !== 'NOT_FOUND') return false;
        notFound();
        return true;
      },
    );
    if (found === undefined) return;
    useManagerUiStore().select(found.siteId, 'requests');
    await load(found.siteId);
    detail.value = found;
  }

  function listen(ctx: FeatureContext): () => void {
    return ctx.core.on('capture.requests.added', ({ siteId: id }) => {
      if (id === siteId.value) void load(id);
    });
  }

  return {
    siteId,
    items,
    next,
    dropped,
    loaded,
    filter,
    detail,
    mode,
    load,
    more,
    setFilter,
    select,
    clear,
    exportShown,
    setMode,
    readMode,
    open,
    listen,
  };
});
