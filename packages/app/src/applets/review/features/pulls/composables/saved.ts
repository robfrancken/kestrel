import { PullFilterSchema, RepoRefSchema, type PullFilter, type RepoRef } from '@suite/contracts';

import { RECENT_MAX } from './model';

// What the applet keeps in the window's `applets.review.data` (spec 02 §2.10): the repository, the recent ones, the
// filter, the browser and the open pull request.

export interface Saved {
  repository: RepoRef | null; // null: the window's Project's repository
  recent: RepoRef[];
  filter: PullFilter;
  browser: string | null;
  selected: number | null;
}

export const NOTHING_SAVED: Saved = {
  repository: null,
  recent: [],
  filter: 'all',
  browser: null,
  selected: null,
};

/** The saved part, keeping only well-formed values: the data comes from disk. */
export function parseSaved(data: unknown): Saved {
  const saved = (data ?? {}) as Record<string, unknown>;
  const repo = (value: unknown): RepoRef | null => {
    const parsed = RepoRefSchema.safeParse(value);
    return parsed.success ? parsed.data : null;
  };
  const recent = Array.isArray(saved['recent']) ? saved['recent'].map(repo) : [];
  const browser = saved['browser'];
  const selected = saved['selected'];
  return {
    repository: repo(saved['repository']),
    recent: recent.filter((r): r is RepoRef => r !== null).slice(0, RECENT_MAX),
    filter: PullFilterSchema.safeParse(saved['filter']).data ?? 'all',
    browser: typeof browser === 'string' && browser.length > 0 && browser.length <= 80 ? browser : null,
    selected: Number.isInteger(selected) && (selected as number) > 0 ? (selected as number) : null,
  };
}
