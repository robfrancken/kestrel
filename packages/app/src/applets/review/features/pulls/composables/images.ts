import type { ReviewEvidence } from '@suite/contracts';
import { inject, onScopeDispose, provide, shallowRef, watch, type InjectionKey, type Ref } from 'vue';

// The open checklist's screenshots as blob URLs (review Phase 2 plan §3.4, "UI"): made from the bytes the core sends,
// with the type it detected, for `<img>` (allowed by the CSP, and an image runs no script). A URL is revoked when its
// screenshot goes and when the checklist leaves the screen; the bytes live only in these blobs, never in a store.

export interface EvidenceImages {
  /** Each shown screenshot's URL, by id, once its bytes have arrived. */
  urls: Readonly<Ref<ReadonlyMap<string, string>>>;
}

const KEY: InjectionKey<EvidenceImages> = Symbol('review.evidence.images');

export function provideEvidenceImages(
  items: () => readonly ReviewEvidence[],
  read: (evidence: ReviewEvidence) => Promise<Blob>,
): EvidenceImages {
  const urls = shallowRef<ReadonlyMap<string, string>>(new Map());
  const loading = new Set<string>();
  let disposed = false;
  const shown = (id: string): boolean => !disposed && items().some((evidence) => evidence.id === id);

  function sync(list: readonly ReviewEvidence[]): void {
    const ids = new Set(list.map((evidence) => evidence.id));
    const kept = new Map<string, string>();
    for (const [id, url] of urls.value) {
      if (ids.has(id)) kept.set(id, url);
      else URL.revokeObjectURL(url);
    }
    if (kept.size !== urls.value.size) urls.value = kept;
    for (const evidence of list) {
      if (urls.value.has(evidence.id) || loading.has(evidence.id)) continue;
      loading.add(evidence.id);
      read(evidence)
        .then((blob) => {
          // Gone, or off screen, meanwhile: make no URL that nothing would revoke.
          if (shown(evidence.id))
            urls.value = new Map(urls.value).set(evidence.id, URL.createObjectURL(blob));
        })
        .catch(() => undefined)
        .finally(() => loading.delete(evidence.id));
    }
  }

  watch(items, sync, { immediate: true });
  onScopeDispose(() => {
    disposed = true;
    for (const url of urls.value.values()) URL.revokeObjectURL(url);
    urls.value = new Map();
  });
  const images: EvidenceImages = { urls };
  provide(KEY, images);
  return images;
}

export function useEvidenceImages(): EvidenceImages {
  const images = inject(KEY, null);
  if (!images) throw new Error('No screenshots are provided here');
  return images;
}
