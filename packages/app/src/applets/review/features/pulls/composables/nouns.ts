import type { AccountKind } from '@suite/contracts';
import { useI18n } from 'vue-i18n';

import { useReviewStore } from '../stores/review';

// Review Phase 3 plan §3.3 (PR 12, REVIEW-22): GitLab's words where GitHub's would be wrong (merge request, !12,
// GitLab, a status rather than a check). A key with a GitLab wording has it at review.gitlab.<the same path>; every
// other key, and every key on GitHub, stays as it is.

/** `key`, or its GitLab wording on a GitLab host when there is one. */
export function hostKey(
  key: string,
  host: { kind: AccountKind } | null,
  te: (key: string) => boolean,
): string {
  if (host?.kind !== 'gitlab' || !key.startsWith('review.')) return key;
  const own = `review.gitlab.${key.slice('review.'.length)}`;
  return te(own) ? own : key;
}

/** `t` in the words of the repository's code host. */
export function useHostText(): (key: string, params?: Record<string, unknown>) => string {
  const i18n = useI18n();
  const store = useReviewStore();
  return (key, params) => {
    const chosen = hostKey(key, { kind: store.hostKind }, (own) => i18n.te(own));
    return params ? i18n.t(chosen, params) : i18n.t(chosen);
  };
}
