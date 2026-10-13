import { suiteError } from '@suite/contracts';

/** How long a preview is remembered: as long as the gate's tokens live. */
const TTL_MS = 5 * 60 * 1000;
const MAX_ENTRIES = 1000;

/**
 * The statements each recent preview showed, by digest. A commit or apply regenerates its statements and is refused
 * when they differ from what the preview of the same request showed, also at levels that issue no token ("what you
 * review is what runs", spec 01 §4.4). A request with no recent preview is checked by the gate alone.
 */
export class PreviewLog {
  private readonly entries = new Map<string, { digest: string; at: number }>();

  constructor(private readonly now: () => number = Date.now) {}

  remember(key: string, digest: string): void {
    this.entries.delete(key);
    this.entries.set(key, { digest, at: this.now() });
    for (const [old, entry] of this.entries) {
      if (this.entries.size <= MAX_ENTRIES && this.now() - entry.at < TTL_MS) break;
      this.entries.delete(old);
    }
  }

  /** Throws CONFIRMATION_INVALID when the preview of this request showed other statements. */
  check(key: string, digest: string): void {
    const entry = this.entries.get(key);
    if (!entry || this.now() - entry.at >= TTL_MS) return;
    if (entry.digest !== digest)
      throw suiteError('CONFIRMATION_INVALID', 'The statements are no longer the ones you reviewed', {
        hint: 'The table changed since the preview. Review the changes again.',
      });
  }

  forget(key: string): void {
    this.entries.delete(key);
  }
}
