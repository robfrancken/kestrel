import { PREVIEW_TTL_MS, suiteError } from '@suite/contracts';

// Review design §3.5 and Phase 3 plan §3.2.1: what was previewed, per session, until it is posted. A sign-off and an
// exploratory wrap-up post only what the user saw: the preview's hash must match, it lasts PREVIEW_TTL_MS, and it is
// taken before anything is awaited, so a second press can't post it again; a post that fails before posting anything
// puts it back.

export interface Previewed {
  hash: string;
  /** When it was previewed, in ms. */
  at: number;
}

export interface Previews<T extends Previewed> {
  /** Keeps `preview` for the session, dropping any past PREVIEW_TTL_MS. */
  put(sessionId: string, preview: T): void;
  /** Takes the session's preview of `hash`: PREVIEW_REQUIRED ('missing', 'expired') otherwise. `what` names it. */
  take(sessionId: string, hash: string | undefined, what: string): T;
  /** Puts back a preview whose post stopped before anything was posted, unless a newer one is there. */
  restore(sessionId: string, preview: T): void;
}

export function createPreviews<T extends Previewed>(now: () => Date): Previews<T> {
  const previews = new Map<string, T>();
  return {
    put(sessionId, preview) {
      for (const [id, old] of previews) if (preview.at - old.at > PREVIEW_TTL_MS) previews.delete(id);
      previews.set(sessionId, preview);
    },
    take(sessionId, hash, what) {
      const preview = previews.get(sessionId);
      if (!preview || preview.hash !== hash)
        throw suiteError('PREVIEW_REQUIRED', `Preview the ${what} first`, { data: { reason: 'missing' } });
      previews.delete(sessionId);
      if (now().getTime() - preview.at > PREVIEW_TTL_MS)
        throw suiteError('PREVIEW_REQUIRED', 'The preview is too old: preview it again', {
          data: { reason: 'expired' },
        });
      return preview;
    },
    restore(sessionId, preview) {
      if (!previews.has(sessionId)) previews.set(sessionId, preview);
    },
  };
}
