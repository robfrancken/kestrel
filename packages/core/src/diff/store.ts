import { randomUUID } from 'node:crypto';

import { DIFF_HELD_MAX, DIFF_TTL_MINUTES, suiteError, type DiffOptions } from '@suite/contracts';

import type { ScopeModel } from './model';
import type { ScriptSource } from './plan';

// Held diffs (WP 5.12 §2.6): diff.compare keeps its result here under a random id for DIFF_TTL_MINUTES, at most
// DIFF_HELD_MAX per target connection (the oldest goes). Both models, the plans and the options: names and DDL, no
// rows, no secrets. Expired, dropped and unknown ids all answer NOT_FOUND `diffExpired`.

export interface HeldDiff extends ScriptSource {
  diffId: string;
  targetId: string;
  source: ScopeModel;
  options: DiffOptions;
  /** ms since the epoch. */
  expiresAt: number;
}

export interface DiffStore {
  hold(entry: Omit<HeldDiff, 'diffId' | 'expiresAt'>): HeldDiff;
  get(diffId: string): HeldDiff;
}

export function createDiffStore(now: () => number = Date.now): DiffStore {
  // A Map keeps insertion order: the first entry of a target is its oldest.
  const held = new Map<string, HeldDiff>();
  const sweep = (): void => {
    for (const [id, entry] of held) if (entry.expiresAt <= now()) held.delete(id);
  };
  return {
    hold(entry) {
      sweep();
      const forTarget = [...held.values()].filter((h) => h.targetId === entry.targetId);
      for (const old of forTarget.slice(0, Math.max(0, forTarget.length - DIFF_HELD_MAX + 1)))
        held.delete(old.diffId);
      const diff: HeldDiff = { ...entry, diffId: randomUUID(), expiresAt: now() + DIFF_TTL_MINUTES * 60_000 };
      held.set(diff.diffId, diff);
      return diff;
    },
    get(diffId) {
      sweep();
      const found = held.get(diffId);
      if (!found)
        throw suiteError('NOT_FOUND', 'This comparison has expired.', {
          hint: 'Compare the schemas again.',
          data: { reason: 'diffExpired' },
        });
      return found;
    },
  };
}
