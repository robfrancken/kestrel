import { SHARE_KEY_PARAMETER, type Site, type SiteShare } from '@suite/contracts';
import { onScopeDispose, shallowRef, type Ref } from 'vue';

// Sharing one running site (local sites Phase 3 plan §3.4): what the Share dialog, the header's pill and the badges
// work out from a site and its share. The key never rides in a site's URL: the dialog appends it, for Copy and the QR
// code only, from what start or link handed it.

/** The URL a visitor opens: with `?share-key=` when the key is on. */
export function keyedUrl(url: string, shareSecret: string | null): string {
  if (shareSecret === null) return url;
  const keyed = new URL(url);
  keyed.searchParams.set(SHARE_KEY_PARAMETER, shareSecret);
  return keyed.toString();
}

/** Whole minutes until the share ends, rounded up; 0 once it has. */
export function minutesLeft(share: SiteShare, now: number): number {
  return Math.max(0, Math.ceil((Date.parse(share.expiresAt) - now) / 60_000));
}

/** A share that is starting or on: the indicators show it, and Stop ends it. */
export function shareActive(share: SiteShare | null): share is SiteShare {
  return share?.state === 'starting' || share?.state === 'on';
}

/** Whether the page loads its assets from Vite's dev server, which other devices can't reach (`viteNotShared`). */
export function usesVite(site: Site): boolean {
  return site.processes.some((process) => process.key === 'vite');
}

/** The time now, refreshed every 30 s while the calling component lives: enough for minutes left. */
export function useShareClock(): Ref<number> {
  const now = shallowRef(Date.now());
  const timer = setInterval(() => (now.value = Date.now()), 30_000);
  onScopeDispose(() => clearInterval(timer));
  return now;
}
